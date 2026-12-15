import { z } from 'zod'
import { FunctionId, Rationale } from './common'

/**
 * Stage 1 output. This schema is sent to the LLM as a JSON schema, so every
 * field is required and "absent" is expressed as `null` (strict structured
 * output modes do not support optional properties).
 */
export const Requirement = z.object({
  description: z.string(),
  range: z.string().nullable().describe('e.g. "0-50 C", "400-5000 ppm"; null if unspecified'),
  precision: z.string().nullable().describe('e.g. "+/-0.5 C"; null if unspecified'),
})

export const Parameter = z.object({
  key: z.string().describe('snake_case, e.g. co2_alert_ppm'),
  value: z.number(),
  unit: z.string(),
  rationale: Rationale,
})

export const OpenQuestion = z.object({
  question: z.string(),
  blocking: z.boolean().describe('true only if no sensible default exists'),
  default_answer: z.string().describe('the default used if the user does not answer'),
})

export const Spec = z.object({
  name: z.string().min(2).max(60),
  summary: z.string().max(400),
  functions: z.array(z.object({ id: FunctionId, rationale: Rationale })).min(1),
  inputs: z.array(Requirement),
  outputs: z.array(Requirement),
  power: z.object({
    source: z.enum(['usb_c', 'lipo', 'coin_cell']),
    target_runtime_hours: z.number().positive().nullable(),
  }),
  connectivity: z.enum(['none', 'wifi', 'ble']),
  constraints: z.object({
    max_size_mm: z
      .object({ l: z.number().positive(), w: z.number().positive(), h: z.number().positive() })
      .nullable(),
    cost_ceiling_usd: z.number().positive().nullable(),
    environment: z.enum(['indoor', 'outdoor']),
  }),
  parameters: z.array(Parameter).describe('numeric thresholds and settings the firmware needs'),
  assumptions: z.array(z.string()).describe('anything inferred rather than stated by the user'),
  open_questions: z.array(OpenQuestion).max(2),
})
export type Spec = z.infer<typeof Spec>
