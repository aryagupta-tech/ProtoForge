import { z } from 'zod'
import { CheckResult } from './checks'

export const STAGES = [
  'spec', 'parts', 'netlist', 'pcb', 'enclosure', 'firmware', 'checks', 'bom', 'export',
] as const
export const StageId = z.enum(STAGES)
export type StageId = z.infer<typeof StageId>

const base = { stage: StageId, at: z.number() }

/** Events streamed to the UI over SSE. */
export const StageEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('stage_started'), ...base }),
  z.object({ type: z.literal('stage_log'), ...base, message: z.string() }),
  z.object({
    type: z.literal('stage_completed'),
    ...base,
    duration_ms: z.number(),
    cached: z.boolean(),
    provider: z.string().nullable(),
    artifact: z.unknown(),
  }),
  z.object({ type: z.literal('stage_skipped'), ...base, reason: z.string() }),
  z.object({ type: z.literal('stage_failed'), ...base, error: z.string() }),
  z.object({ type: z.literal('check_result'), ...base, result: CheckResult }),
  z.object({ type: z.literal('run_finished'), ...base, status: z.enum(['ok', 'failed', 'needs_input']) }),
])
export type StageEvent = z.infer<typeof StageEvent>
