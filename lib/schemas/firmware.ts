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
    status: z.enum(['ok', 'failed', 'pending', 'unavailable']).optional(),
    size: z.string().nullable().optional(),
  }),
  family: z.string().optional(),
  hid: z.string().nullable().optional(),
  /** What the live preview needs to run the same alarm logic in the browser. */
  sim: z.object({
    readings: z.array(z.object({ name: z.string(), label: z.string(), unit: z.string(), type: z.enum(['float', 'int', 'bool']) })),
    rules: z.array(z.object({ reading: z.string(), op: z.enum(['<', '>']), constant: z.string(), value: z.number(), source: z.string() })),
    motion_gated: z.boolean(),
    buttons: z.array(z.string()),
    labels: z.array(z.string().nullable()).optional(),
    encoders: z.array(z.string()),
    outputs: z.array(z.string()),
    display: z.enum(['oled', 'tft']).nullable(),
    hid: z.enum(['mouse', 'keyboard', 'gamepad']).nullable(),
    hid_transport: z.enum(['usb', 'ble']).nullable(),
    interval_ms: z.number(),
  }).optional(),
  power: z.object({ sleeps: z.boolean(), cycle_ms: z.number(), awake_ms: z.number(), sleep_uA: z.number(), note: z.string() }).optional(),
})
export type Firmware = z.infer<typeof Firmware>
