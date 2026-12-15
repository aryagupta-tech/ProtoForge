/**
 * Runs the stages in order. Each stage is pure and cached by (stage, version, input).
 * Streams events to the bus; records stage runs in SQLite; writes artifacts to disk.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { allowUnverified, getPart } from '@/lib/catalog'
import { readCache, stageKey, writeCache } from '@/lib/cache'
import { DATA_DIR, recordStage, setProjectStatus } from '@/lib/db'
import { LlmError } from '@/lib/llm'
import { STAGES, type CheckResult, type PartSelection, type Spec, type StageId } from '@/lib/schemas'
import { emit, resetRun } from './bus'
import { partsStage } from './stages/parts'
import { specStage, type SpecInput } from './stages/spec'
import type { Stage } from './types'

/** Stages not implemented yet are reported as skipped so the UI timeline stays honest. */
const NOT_YET: Partial<Record<StageId, string>> = {
  netlist: 'pin assignment + netlist: milestone M1',
  pcb: 'tscircuit schematic + PCB: milestone M1',
  enclosure: 'parametric enclosure: milestone M1',
  firmware: 'firmware generation + compile: milestone M1',
  checks: 'full deterministic checks: milestone M2',
  bom: 'BOM + pricing: milestone M1',
  export: 'zip export: milestone M1',
}

export function artifactPath(projectId: string, stage: string): string {
  return join(DATA_DIR, 'projects', projectId, `${stage}.json`)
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
    writeFileSync(artifactPath(projectId, stage.id), JSON.stringify(artifact, null, 2))
    recordStage({ project_id: projectId, stage: stage.id, status: 'completed', cache_key: key, cached, provider, started_at: started, finished_at: finished })
    emit(projectId, { type: 'stage_completed', stage: id, at: finished, duration_ms: finished - started, cached, provider, artifact })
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

export async function runPipeline(projectId: string, input: SpecInput): Promise<void> {
  resetRun(projectId)
  setProjectStatus(projectId, 'running')
  const finish = (status: 'ok' | 'failed' | 'needs_input') => {
    setProjectStatus(projectId, status)
    emit(projectId, { type: 'run_finished', stage: 'export', at: Date.now(), status })
  }
  try {
    const spec: Spec = await runStage(projectId, specStage, input)

    const blocking = spec.open_questions.filter((q) => q.blocking)
    if (blocking.length) return finish('needs_input')

    const selection: PartSelection = await runStage(projectId, partsStage, spec)

    for (const u of selection.unmet)
      check(projectId, 'parts', {
        id: 'parts.unmet', stage: 'parts', severity: 'error', passed: false,
        message: `Cannot meet "${u.requirement}": ${u.reason}`, fix_suggestion: 'Relax the requirement or add a suitable part to the catalog.', auto_fixable: false,
      })
    const unverified = [...new Set(selection.parts.map((p) => p.catalog_id))].filter((id) => !getPart(id).verified)
    if (unverified.length && allowUnverified())
      check(projectId, 'parts', {
        id: 'catalog.unverified', stage: 'parts', severity: 'warn', passed: false,
        message: `${unverified.length} part(s) have not been verified against their datasheets yet: ${unverified.join(', ')}`,
        fix_suggestion: 'Verify the listed fields with `npm run validate-catalog`, then set verified: true.', auto_fixable: false,
      })

    for (const s of STAGES) {
      const reason = NOT_YET[s]
      if (reason) emit(projectId, { type: 'stage_skipped', stage: s, at: Date.now(), reason })
    }
    finish(selection.unmet.length ? 'failed' : 'ok')
  } catch {
    finish('failed')
  }
}
