import { z } from 'zod'

/**
 * Shared vocabulary between the LLM, the catalog and the checks.
 * A device function is something the user asked for; catalog parts declare
 * which functions they can provide via `capability_tags`.
 */
export const FUNCTION_IDS = [
  'sense_temperature',
  'sense_humidity',
  'sense_co2',
  'display_text',
  'audible_alert',
  'rgb_led',
  'button_input',
  'sense_pressure',
  'sense_light',
  'sense_motion',
  'sense_distance',
  'sense_acceleration',
  'sense_soil_moisture',
  'status_led',
  'relay_output',
  'servo_output',
  'wifi',
  'ble',
] as const
export const FunctionId = z.enum(FUNCTION_IDS)
export type FunctionId = z.infer<typeof FunctionId>

/** A short human-readable justification attached to every decision. */
export const Rationale = z.string().min(3).max(400)

export const Severity = z.enum(['error', 'warn', 'info'])
export type Severity = z.infer<typeof Severity>

export const Dimensions = z.object({
  l: z.number().positive(),
  w: z.number().positive(),
  h: z.number().positive(),
})
export type Dimensions = z.infer<typeof Dimensions>

export const Vec2 = z.object({ x: z.number(), y: z.number() })
export type Vec2 = z.infer<typeof Vec2>
