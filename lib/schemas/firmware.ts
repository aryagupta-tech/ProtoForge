import { z } from 'zod'

/** What the LLM returns in Stage 6: only application logic, slotted into templates. */
export const FirmwareLogicLLM = z.object({
  loop_body: z.string().describe('C++ statements placed inside loop(); may call module functions only'),
  helpers: z.string().describe('extra C++ helper functions; may be empty'),
  rationale: z.string(),
})
export type FirmwareLogicLLM = z.infer<typeof FirmwareLogicLLM>

export const Firmware = z.object({
  board_fqbn: z.string(),
  files: z.array(z.object({ path: z.string(), content: z.string() })),
  libraries: z.array(z.object({ name: z.string(), version: z.string() })),
  compile: z.object({
    ok: z.boolean(),
    log: z.string(),
    binary_path: z.string().nullable(),
    attempts: z.number().int(),
  }),
})
export type Firmware = z.infer<typeof Firmware>
