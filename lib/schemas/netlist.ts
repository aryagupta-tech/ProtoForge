import { z } from 'zod'
import { Rationale } from './common'

/** What the LLM returns in Stage 3: MCU pin -> peripheral signal assignments. */
export const PinAssignmentLLM = z.object({
  assignments: z.array(
    z.object({
      signal: z.string(),
      mcu_pin: z.string(),
      rationale: Rationale,
    }),
  ),
})
export type PinAssignmentLLM = z.infer<typeof PinAssignmentLLM>

export const PinRef = z.object({ ref: z.string(), pin: z.string() })

export const Net = z.object({
  name: z.string(),
  kind: z.enum(['power', 'ground', 'signal', 'bus']),
  connections: z.array(PinRef).min(2),
})
export type Net = z.infer<typeof Net>

export const NetlistComponent = z.object({
  ref: z.string(),
  catalog_id: z.string(),
  mpn: z.string(),
  value: z.string().nullable(),
  role: z.string(),
  category: z.string(),
  parent: z.string().nullable(),
  pins: z.array(z.object({ number: z.string(), name: z.string(), net: z.string().nullable() })),
})
export type NetlistComponent = z.infer<typeof NetlistComponent>

export const Netlist = z.object({
  components: z.array(NetlistComponent),
  nets: z.array(Net),
  pin_map: z.array(z.object({ signal: z.string(), mcu_pin: z.string(), rationale: Rationale, source: z.enum(['llm', 'rule']) })),
  mcu_ref: z.string(),
  warnings: z.array(z.string()),
  /** Signals that found no free MCU pin (the part is placed but not wired to the MCU). */
  unassigned: z.array(z.string()).default([]),
})
export type Netlist = z.infer<typeof Netlist>
