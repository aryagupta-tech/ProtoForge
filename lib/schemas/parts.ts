import { z } from 'zod'
import { FunctionId, Rationale } from './common'

/** What the LLM returns in Stage 2: choices drawn ONLY from the candidate list it was given. */
export const PartChoiceLLM = z.object({
  mcu: z.object({ catalog_id: z.string(), rationale: Rationale }),
  choices: z.array(
    z.object({
      functions: z.array(FunctionId).min(1),
      catalog_id: z.string(),
      qty: z.number().int().positive(),
      rationale: Rationale,
    }),
  ),
  unmet: z.array(z.object({ function: FunctionId, reason: z.string() })),
})
export type PartChoiceLLM = z.infer<typeof PartChoiceLLM>

/** Stage 2 output: LLM choices + deterministically-added support parts. */
export const SelectedPart = z.object({
  ref: z.string(),
  catalog_id: z.string(),
  role: z.string(),
  qty: z.number().int().positive(),
  rationale: Rationale,
  source: z.enum(['llm', 'rule', 'user']),
  /** Ref of the part that required this support part, if any. */
  parent: z.string().nullable(),
  /** Pin number -> net token for support parts (resolved in the netlist stage). */
  nets: z.record(z.string(), z.string()).nullable(),
})
export type SelectedPart = z.infer<typeof SelectedPart>

export const PartOption = z.object({
  /** Stable key for a chosen part: "mcu" or the functions it covers, e.g. "sense_temperature + sense_humidity". */
  role: z.string(),
  current: z.string().nullable(),
  model_pick: z.string(),
  removable: z.boolean(),
  choices: z.array(z.object({ id: z.string(), mpn: z.string(), description: z.string(), unit_usd: z.number(), verified: z.boolean() })),
})
export type PartOption = z.infer<typeof PartOption>

export const PartSelection = z.object({
  parts: z.array(SelectedPart),
  alternatives: z.array(z.object({ role: z.string(), catalog_ids: z.array(z.string()) })),
  unmet: z.array(z.object({ requirement: z.string(), reason: z.string() })),
  /** The model's raw pick, kept so the build can be re-assembled with the user's changes. */
  choice: PartChoiceLLM.optional(),
  /** Every swappable part with the catalog parts that can do the same job. */
  options: z.array(PartOption).optional(),
})
export type PartSelection = z.infer<typeof PartSelection>
