import { z } from 'zod'

/**
 * Shared vocabulary between the LLM, the catalog and the checks.
 * A device function is something the user asked for; catalog parts declare
 * which functions they can provide via `capability_tags`.
 */
export const FUNCTION_INFO = {
  sense_temperature: 'measure air or surface temperature',
  sense_humidity: 'measure relative humidity',
  sense_co2: 'measure CO2 concentration (air quality)',
  sense_pressure: 'measure barometric pressure',
  sense_light: 'measure ambient light level',
  sense_motion: 'detect a person moving nearby (PIR presence sensor). NOT mouse tracking',
  sense_distance: 'measure distance to an object (time-of-flight)',
  sense_acceleration: 'measure acceleration, tilt, shock or vibration',
  sense_soil_moisture: 'measure soil moisture with a probe',
  sense_heart_rate: 'measure pulse / heart rate and blood oxygen from a fingertip or wrist',
  sense_sound: 'measure loudness with a microphone',
  sense_touch: 'capacitive touch pad input',
  sense_weight: 'weigh things with a load cell (scales)',
  sense_location: 'GPS position and speed',
  track_surface: 'optical sensor that tracks movement over a desk (computer mouse)',
  scroll_wheel: 'rotary encoder: scroll wheel, volume or menu knob',
  joystick_input: 'analog thumbstick (game controllers, robot remotes)',
  button_input: 'push buttons, mouse clicks or keyboard keys',
  display_text: 'small monochrome screen for text and numbers (OLED)',
  display_graphics: 'colour graphics screen (TFT LCD)',
  audible_alert: 'beeps and alarms (buzzer)',
  audio_output: 'speaker for sound, tones and voice prompts',
  vibration: 'haptic feedback / vibration motor',
  rgb_led: 'colour or addressable LEDs (RGB lighting)',
  status_led: 'a plain indicator light',
  relay_output: 'switch an external load on and off (relay)',
  servo_output: 'drive a hobby servo',
  motor_drive: 'drive DC motors forwards and backwards (wheels, pumps, fans)',
  ir_receive: 'receive infrared remote-control codes',
  ir_transmit: 'send infrared remote-control codes (TV, AC remotes)',
  sd_storage: 'log data to a microSD card',
  rfid_read: 'read RFID / NFC cards and tags',
  hid_mouse: 'acts as a computer mouse over USB or Bluetooth',
  hid_keyboard: 'acts as a computer keyboard / macro pad over USB or Bluetooth',
  hid_gamepad: 'acts as a game controller over USB or Bluetooth',
  wifi: 'Wi-Fi connectivity',
  ble: 'Bluetooth Low Energy connectivity',
} as const
export const FUNCTION_IDS = Object.keys(FUNCTION_INFO) as [keyof typeof FUNCTION_INFO, ...(keyof typeof FUNCTION_INFO)[]]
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
