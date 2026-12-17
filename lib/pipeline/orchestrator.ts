/**
 * Runs the nine stages in order. Each stage is pure and cached by (stage, version, input).
 * Streams events to the bus; records stage runs in SQLite; writes artifacts to disk.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readCache, stageKey, writeCache } from '@/lib/cache'
import { getPart } from '@/lib/catalog'
import { DATA_DIR, getDb, recordStage, setProjectStatus } from '@/lib/db'
import { LlmError } from '@/lib/llm'
import { Customization, STAGES, type CheckResult, type PartSelection, type Spec, type StageId } from '@/lib/schemas'
import { assembleParts } from './assemble'
import { emit, resetRun } from './bus'
import { bomStage } from './stages/bom'
import { checksStage } from './stages/checks'
import { enclosureStage } from './stages/enclosure'
import { exportStage } from './stages/export'
import { firmwareStage } from './stages/firmware'
import { netlistStage } from './stages/netlist'
import { partsStage } from './stages/parts'
import { pcbStage, type PcbArtifact } from './stages/pcb'
import { specStage, type SpecInput } from './stages/spec'
import type { Stage } from './types'

export function artifactPath(projectId: string, stage: string): string {
  return join(DATA_DIR, 'projects', projectId, `${stage}.json`)
}

/** What travels over SSE: large text artifacts are trimmed; the full artifact is on disk. */
function light(stage: StageId, artifact: unknown): unknown {
  if (stage === 'pcb') {
    const { gerbers, drill, schematic_svg, pick_place, ...rest } = artifact as PcbArtifact
    void gerbers; void drill; void schematic_svg; void pick_place
    return rest
  }
  return artifact
}

async function runStage<I, O>(projectId: string, stage: Stage<I, O>, input: I): Promise<O> {
  const id = stage.id as StageId
  const started = Date.now()
  const key = stageKey(stage.id, stage.version, input)
  emit(projectId, { type: 'stage_started', stage: id, at: started })
  recordStage({ project_id: projectId, stage: stage.id, status: 'running', cache_key: key, started_at: started })
  const log = (message: string) => emit(projectId, { type: 'stage_log', stage: id, at: Date.now(), message })

  try {
    let artifact = readCache<O>(stage.id, key)
    let provider: string | null = null
    const cached = artifact !== null
    if (cached) log('cache hit: input unchanged since last run')
    else {
      const out = await stage.run(input, { log })
      artifact = out.artifact
      provider = out.provider
      writeCache(stage.id, key, artifact, { provider })
    }
    const finished = Date.now()
    mkdirSync(join(DATA_DIR, 'projects', projectId), { recursive: true })
    writeFileSync(artifactPath(projectId, stage.id), JSON.stringify(artifact))
    recordStage({ project_id: projectId, stage: stage.id, status: 'completed', cache_key: key, cached, provider, started_at: started, finished_at: finished })
    emit(projectId, { type: 'stage_completed', stage: id, at: finished, duration_ms: finished - started, cached, provider, artifact: light(id, artifact) })
    return artifact as O
  } catch (e) {
    const error = e instanceof LlmError ? `${e.message}\n${e.details.map((d) => `  - ${d}`).join('\n')}` : (e as Error).message
    recordStage({ project_id: projectId, stage: stage.id, status: 'failed', cache_key: key, error, started_at: started, finished_at: Date.now() })
    emit(projectId, { type: 'stage_failed', stage: id, at: Date.now(), error })
    throw e
  }
}

function check(projectId: string, stage: StageId, result: CheckResult) {
  emit(projectId, { type: 'check_result', stage, at: Date.now(), result })
}

function skipFrom(projectId: string, from: StageId, reason: string) {
  for (const s of STAGES.slice(STAGES.indexOf(from)))
    emit(projectId, { type: 'stage_skipped', stage: s, at: Date.now(), reason })
}

/** The spec with the user's edited thresholds and intervals. */
function customizedSpec(spec: Spec, custom: Customization): Spec {
  return {
    ...spec,
    parameters: spec.parameters.map((p) =>
      p.key in custom.parameters && custom.parameters[p.key] !== p.value
        ? { ...p, value: custom.parameters[p.key], rationale: `Set by you (the model suggested ${p.value} ${p.unit}).` }
        : p),
  }
}

/** Re-assemble the model's pick with the user's part swaps and removals. */
function customizedSelection(sel: PartSelection, spec: Spec, custom: Customization): { selection: PartSelection; changes: string[] } {
  if (!sel.choice) return { selection: sel, changes: [] }
  const { parts, options, removed } = assembleParts(spec, sel.choice, custom.parts)
  const changes = [
    ...parts.filter((p) => p.source === 'user').map((p) => `${p.ref} is your choice: ${p.catalog_id}`),
    ...removed.map((r) => `left out at your request: ${r.replace(/_/g, ' ')}`),
  ]
  return { selection: { ...sel, parts, options }, changes }
}

export async function runPipeline(projectId: string, input: SpecInput, customInput: unknown = {}): Promise<void> {
  const custom = Customization.parse(customInput ?? {})
  resetRun(projectId)
  setProjectStatus(projectId, 'running')
  const finish = (status: 'ok' | 'failed' | 'needs_input') => {
    setProjectStatus(projectId, status)
    emit(projectId, { type: 'run_finished', stage: 'export', at: Date.now(), status })
  }
  let current: StageId = 'spec'
  try {
    const spec = await runStage(projectId, specStage, input)
    if (spec.open_questions.some((q) => q.blocking)) {
      skipFrom(projectId, 'parts', 'waiting for your answers')
      return finish('needs_input')
    }

    current = 'parts'
    const modelSelection = await runStage(projectId, partsStage, spec)
    const { selection, changes } = customizedSelection(modelSelection, spec, custom)
    if (changes.length || modelSelection.choice) {
      for (const c of changes) emit(projectId, { type: 'stage_log', stage: 'parts', at: Date.now(), message: c })
      // Re-announce (and store) the parts so the UI and reloads show the build as customized.
      writeFileSync(artifactPath(projectId, 'parts'), JSON.stringify(selection))
      emit(projectId, { type: 'stage_completed', stage: 'parts', at: Date.now(), duration_ms: 0, cached: true, provider: null, artifact: selection })
    }
    const built = customizedSpec(spec, custom)
    if (selection.unmet.length) {
      for (const u of selection.unmet)
        check(projectId, 'parts', {
          id: 'parts.unmet', stage: 'parts', severity: 'error', passed: false,
          message: `Cannot meet "${u.requirement}": ${u.reason}`, fix_suggestion: 'Relax the requirement or add a suitable part to the catalog.', auto_fixable: false,
        })
      skipFrom(projectId, 'netlist', 'stopped: a requirement cannot be met with catalog parts')
      return finish('failed')
    }

    current = 'netlist'
    const netlist = await runStage(projectId, netlistStage, selection)
    current = 'pcb'
    const routed = await runStage(projectId, pcbStage, netlist)
    const pcb = custom.board.thickness ? { ...routed, board: { ...routed.board, thickness: custom.board.thickness } } : routed
    current = 'enclosure'
    const offBoard = netlist.components
      .filter((c) => getPart(c.catalog_id).mech.off_board)
      .map((c) => { const d = getPart(c.catalog_id).dimensions_mm; return { ref: c.ref, l: d.l, w: d.w, h: d.h } })
    const enclosure = await runStage(projectId, enclosureStage, { board: pcb.board, label: spec.name, off_board: offBoard, options: custom.enclosure })
    current = 'firmware'
    const firmware = await runStage(projectId, firmwareStage, { spec: built, netlist })
    current = 'checks'
    const checks = await runStage(projectId, checksStage, {
      spec: built, selection, netlist,
      pcb: { routed: pcb.routed, route_note: pcb.route_note, errors: pcb.errors, approximate_footprints: pcb.approximate_footprints, board: pcb.board },
      enclosure: { fit: enclosure.fit },
      firmware: { compile: firmware.compile },
    })
    for (const c of checks) check(projectId, c.stage as StageId, c)
    current = 'bom'
    const bom = await runStage(projectId, bomStage, {
      selection, board: { width: pcb.board.outline.width, height: pcb.board.outline.height }, volume_cm3: enclosure.volume_cm3, build_qty: 1,
    })
    current = 'export'
    await runStage(projectId, exportStage, { spec: built, selection, netlist, pcb, enclosure, firmware, checks, bom, custom })
    finish('ok')
  } catch {
    const next = STAGES[STAGES.indexOf(current) + 1]
    if (next) skipFrom(projectId, next, `blocked: the ${current} stage failed`)
    finish('failed')
  }
}

/**
 * Rebuild a finished project's event stream from what is on disk, for links opened after the
 * server restarted (the live event log is in memory only).
 */
export function replayFromDisk(projectId: string, status: string): StageEventLike[] {
  const runs = getDb().prepare('SELECT stage, provider, started_at, finished_at FROM stage_runs WHERE project_id = ?').all(projectId) as { stage: string; provider: string | null; started_at: number; finished_at: number | null }[]
  const byStage = new Map(runs.map((r) => [r.stage, r]))
  const out: StageEventLike[] = []
  const now = Date.now()
  for (const stage of STAGES) {
    const p = artifactPath(projectId, stage)
    if (!existsSync(p)) continue
    const r = byStage.get(stage)
    const artifact = JSON.parse(readFileSync(p, 'utf8'))
    out.push({ type: 'stage_completed', stage, at: now, duration_ms: r?.finished_at ? r.finished_at - r.started_at : 0, cached: true, provider: r?.provider ?? null, artifact: light(stage, artifact) })
    if (stage === 'checks') for (const c of artifact as CheckResult[]) out.push({ type: 'check_result', stage: c.stage as StageId, at: now, result: c })
  }
  const done = new Set(out.map((e) => e.stage))
  for (const stage of STAGES) if (!done.has(stage)) out.push({ type: 'stage_skipped', stage, at: now, reason: 'not built on this run' })
  out.push({ type: 'run_finished', stage: 'export', at: now, status: status === 'ok' || status === 'needs_input' ? status : 'failed' })
  return out
}
type StageEventLike = import('@/lib/schemas').StageEvent
