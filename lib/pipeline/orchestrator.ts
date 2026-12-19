/**
 * Runs the nine stages in order. Each stage is pure and cached by (stage, version, input).
 * Streams events to the bus; records stage runs in SQLite; writes artifacts to disk.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readCache, stageKey, writeCache } from '@/lib/cache'
import { caseDefaults } from '@/lib/enclosure/profile'
import { getPart } from '@/lib/catalog'
import { DATA_DIR, getDb, recordStage, setProjectStatus } from '@/lib/db'
import { LlmError } from '@/lib/llm'
import { Customization, STAGES, type CheckResult, type Firmware, type PartChoiceLLM, type PartSelection, type Spec, type StageId } from '@/lib/schemas'
import { compileCheck } from '@/lib/checks/run'
import { compileKey, compileQueued } from '@/lib/firmware/compile'
import { assembleParts } from './assemble'
import { emit, resetRun, touchedStages } from './bus'
import { bomStage } from './stages/bom'
import { checksStage } from './stages/checks'
import { enclosureStage } from './stages/enclosure'
import { exportStage, type ExportInput, type ExportArtifact } from './stages/export'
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

/**
 * Compile in the background after the run; when the build finishes (and the design has not
 * changed meanwhile), store the result and announce the updated firmware and check.
 */
async function compileAfter(projectId: string, input: ExportInput, currentRun: () => boolean) {
  const { firmware } = input
  const key = compileKey(firmware.files, firmware.board_fqbn)
  emit(projectId, { type: 'stage_log', stage: 'firmware', at: Date.now(), message: 'compiling with arduino-cli (queued, one build at a time)' })
  const r = await compileQueued(firmware.files, firmware.board_fqbn)
  if (!currentRun()) return
  const path = artifactPath(projectId, 'firmware')
  if (!existsSync(path)) return
  const current = JSON.parse(readFileSync(path, 'utf8')) as Firmware
  if (compileKey(current.files, current.board_fqbn) !== key) return
  const status = r.ok ? 'ok' as const : r.available ? 'failed' as const : 'unavailable' as const
  const next: Firmware = { ...current, compile: { ok: r.ok, log: r.log, binary_path: null, attempts: r.available ? 1 : 0, status, size: r.size } }
  const result = compileCheck(next.compile)
  const replace = (c: CheckResult) => c.id === 'firmware.compile' ? result : c
  // The initial download is usable while compiling. Refresh its report and checks
  // together, retaining any unmet requirements included only in the export.
  const updated = { ...input, firmware: next, checks: input.checks.map(replace) }
  const keyExport = stageKey(exportStage.id, exportStage.version, updated)
  let pkg = readCache<ExportArtifact>('export', keyExport)
  if (!pkg) {
    pkg = (await exportStage.run(updated, { log() {} })).artifact
    writeCache('export', keyExport, pkg)
  }
  // A colour or part change can start during ZIP compression, even with identical firmware.
  if (!currentRun()) return
  writeFileSync(artifactPath(projectId, 'export'), JSON.stringify(pkg))
  writeFileSync(path, JSON.stringify(next))
  const checksPath = artifactPath(projectId, 'checks')
  if (existsSync(checksPath)) {
    const checks = JSON.parse(readFileSync(checksPath, 'utf8')) as CheckResult[]
    writeFileSync(checksPath, JSON.stringify(checks.map(replace)))
  }
  emit(projectId, { type: 'stage_log', stage: 'firmware', at: Date.now(), message: r.ok ? `compiled in ${(r.ms / 1000).toFixed(0)} s${r.size ? `: ${r.size}` : ''}` : r.available ? 'compile failed' : 'not compiled here' })
  emit(projectId, { type: 'stage_completed', stage: 'firmware', at: Date.now(), duration_ms: r.ms, cached: false, provider: null, artifact: next })
  emit(projectId, { type: 'check_result', stage: 'firmware', at: Date.now(), result })
}


export interface RunOptions {
  /** A spec edited in chat: used instead of asking the model for one. */
  specOverride?: Spec | null
  /** The previous design's part pick, so an edit keeps what still fits. */
  previous?: PartChoiceLLM | null
}

export async function runPipeline(projectId: string, input: SpecInput, customInput: unknown = {}, opts: RunOptions = {}): Promise<void> {
  const custom = Customization.parse(customInput ?? {})
  const currentRun = resetRun(projectId)
  setProjectStatus(projectId, 'running')
  const finish = (status: 'ok' | 'failed' | 'needs_input') => {
    setProjectStatus(projectId, status)
    emit(projectId, { type: 'run_finished', stage: 'export', at: Date.now(), status })
  }
  // A stage that fails no longer stops the build: what does not depend on it still builds.
  const attempt = async <T>(fn: () => Promise<T>): Promise<T | null> => { try { return await fn() } catch { return null } }
  const skip = (stage: StageId, reason: string) => emit(projectId, { type: 'stage_skipped', stage, at: Date.now(), reason })
  try {
    let spec: Spec
    if (opts.specOverride) {
      spec = opts.specOverride
      const at = Date.now()
      emit(projectId, { type: 'stage_started', stage: 'spec', at })
      emit(projectId, { type: 'stage_log', stage: 'spec', at, message: 'using the spec as edited in chat' })
      mkdirSync(join(DATA_DIR, 'projects', projectId), { recursive: true })
      writeFileSync(artifactPath(projectId, 'spec'), JSON.stringify(spec))
      recordStage({ project_id: projectId, stage: 'spec', status: 'completed', cached: true, provider: 'edit', started_at: at, finished_at: at })
      emit(projectId, { type: 'stage_completed', stage: 'spec', at, duration_ms: 0, cached: true, provider: 'edit', artifact: spec })
    } else {
      spec = await runStage(projectId, specStage, input)
    }
    if (spec.open_questions.some((q) => q.blocking)) {
      skipFrom(projectId, 'parts', 'waiting for your answers')
      return finish('needs_input')
    }

    const modelSelection = await runStage(projectId, partsStage, { spec, previous: opts.previous ?? null })
    const { selection, changes } = customizedSelection(modelSelection, spec, custom)
    if (changes.length || modelSelection.choice) {
      for (const c of changes) emit(projectId, { type: 'stage_log', stage: 'parts', at: Date.now(), message: c })
      // Re-announce (and store) the parts so the UI and reloads show the build as customized.
      writeFileSync(artifactPath(projectId, 'parts'), JSON.stringify(selection))
      emit(projectId, { type: 'stage_completed', stage: 'parts', at: Date.now(), duration_ms: 0, cached: true, provider: null, artifact: selection })
    }
    const built = customizedSpec(spec, custom)
    // Requirements no catalog part meets are reported, and everything else is still built.
    const unmetChecks: CheckResult[] = selection.unmet.map((u) => ({
      id: 'parts.unmet', stage: 'parts', severity: 'error', passed: false,
      message: `Not covered yet: "${u.requirement.replace(/_/g, ' ')}". ${u.reason}. The rest of the device is built without it.`,
      fix_suggestion: 'Ask for a different way to do it in chat, or leave it out.', auto_fixable: false,
    }))
    for (const c of unmetChecks) check(projectId, 'parts', c)
    if (selection.unmet.length) emit(projectId, { type: 'stage_log', stage: 'parts', at: Date.now(), message: `continuing without ${selection.unmet.map((u) => u.requirement).join(', ')}` })

    const netlist = await runStage(projectId, netlistStage, selection)
    const routed = await runStage(projectId, pcbStage, netlist)
    const pcb = custom.board.thickness ? { ...routed, board: { ...routed.board, thickness: custom.board.thickness } } : routed

    const offBoard = netlist.components
      .filter((c) => getPart(c.catalog_id).mech.off_board)
      .map((c) => { const p = getPart(c.catalog_id); const d = p.dimensions_mm; return { ref: c.ref, l: d.l, w: d.w, h: d.h, feature: p.mech.feature } })
    const options = { ...caseDefaults(spec), ...custom.enclosure }
    if (pcb.board.layout === 'mouse') options.shape = 'mouse'
    else if (pcb.board.layout === 'keyboard') options.shape = 'box'
    else if (options.shape === 'mouse') options.shape = 'pebble'
    const enclosure = await attempt(() => runStage(projectId, enclosureStage, {
      board: pcb.board, label: spec.name, off_board: offBoard, options,
    }))
    const firmware = await attempt(() => runStage(projectId, firmwareStage, { spec: built, netlist }))
    const checks = await runStage(projectId, checksStage, {
      spec: built, selection, netlist,
      pcb: { routed: pcb.routed, route_note: pcb.route_note, errors: pcb.errors, approximate_footprints: pcb.approximate_footprints, board: pcb.board },
      enclosure: enclosure ? { fit: enclosure.fit } : null,
      firmware: firmware ? { compile: firmware.compile, power: firmware.power, hid: firmware.hid ?? null } : null,
    })
    for (const c of checks) check(projectId, c.stage as StageId, c)
    const bom = await runStage(projectId, bomStage, {
      selection, board: { width: pcb.board.outline.width, height: pcb.board.outline.height }, volume_cm3: enclosure?.volume_cm3 ?? 0, build_qty: 1,
      bought: spec.bought_modules ?? [],
      features: {
        layout: pcb.board.layout ?? 'generic',
        keys: pcb.board.edge_features.filter((f) => f.kind === 'key').map((f) => f.key_u ?? 1),
        screws: pcb.board.mounting_holes.length,
      },
    })
    if (!enclosure || !firmware) {
      skip('export', `not packaged: the ${!enclosure ? 'enclosure' : 'firmware'} stage failed`)
      return finish('failed')
    }
    const bundle = { spec: built, selection, netlist, pcb, enclosure, firmware, checks: [...unmetChecks, ...checks], bom, custom }
    await runStage(projectId, exportStage, bundle)
    finish('ok')
    if (firmware.compile.status === 'pending') void compileAfter(projectId, bundle, currentRun).catch(error => {
      console.error('Background firmware update failed', projectId, error)
    })
  } catch {
    // Only the spec, parts, netlist, checks or BOM stages can end here; mark the rest as not built.
    const done = touchedStages(projectId)
    for (const s of STAGES) if (!done.has(s)) skip(s, 'blocked by an earlier stage')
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
