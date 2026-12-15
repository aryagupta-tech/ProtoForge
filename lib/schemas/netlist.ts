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

export const Netlist = z.object({
  components: z.array(z.object({ ref: z.string(), catalog_id: z.string() })),
  nets: z.array(Net),
  pin_map: z.array(z.object({ signal: z.string(), mcu_pin: z.string(), rationale: Rationale })),
})
export type Netlist = z.infer<typeof Netlist>
