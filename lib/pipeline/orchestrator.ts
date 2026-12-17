/**
 * Runs the nine stages in order. Each stage is pure and cached by (stage, version, input).
 * Streams events to the bus; records stage runs in SQLite; writes artifacts to disk.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readCache, stageKey, writeCache } from '@/lib/cache'
import { getPart } from '@/lib/catalog'
import { DATA_DIR, recordStage, setProjectStatus } from '@/lib/db'
import { LlmError } from '@/lib/llm'
import { STAGES, type CheckResult, type StageId } from '@/lib/schemas'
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

export async function runPipeline(projectId: string, input: SpecInput): Promise<void> {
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
    const selection = await runStage(projectId, partsStage, spec)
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
    const pcb = await runStage(projectId, pcbStage, netlist)
    current = 'enclosure'
    const offBoard = netlist.components
      .filter((c) => getPart(c.catalog_id).mech.off_board)
      .map((c) => { const d = getPart(c.catalog_id).dimensions_mm; return { ref: c.ref, l: d.l, w: d.w, h: d.h } })
    const enclosure = await runStage(projectId, enclosureStage, { board: pcb.board, label: spec.name, off_board: offBoard })
    current = 'firmware'
    const firmware = await runStage(projectId, firmwareStage, { spec, netlist })
    current = 'checks'
    const checks = await runStage(projectId, checksStage, {
      spec, selection, netlist,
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
    await runStage(projectId, exportStage, { spec, selection, netlist, pcb, enclosure, firmware, checks, bom })
    finish('ok')
  } catch {
    const next = STAGES[STAGES.indexOf(current) + 1]
    if (next) skipFrom(projectId, next, `blocked: the ${current} stage failed`)
    finish('failed')
  }
}
