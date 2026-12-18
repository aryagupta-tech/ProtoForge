import { z } from 'zod'
import { Dimensions } from './common'

/**
 * A curated part. The LLM may only ever reference parts by `id`; every
 * electrical / mechanical number comes from here, never from the model.
 */
export const PinFunction = z.enum([
  'gpio', 'adc', 'pwm', 'i2c_sda', 'i2c_scl', 'spi', 'uart_tx', 'uart_rx',
  'usb_dp', 'usb_dm', 'power', 'ground', 'enable', 'strapping', 'avoid',
  'passive', 'data_in', 'data_out', 'cc', 'nc', 'spi_sck', 'spi_mosi', 'spi_miso',
])

export const Pin = z.object({
  name: z.string(),
  number: z.string(),
  functions: z.array(PinFunction),
  voltage_domain: z.string().nullable(),
  /**
   * Net token this pin always connects to. Global nets: GND, 3V3, VBUS, EN, CC1, CC2,
   * USB_DP, USB_DM, I2C_SDA, I2C_SCL. "$X" tokens are local to the owning instance
   * ($SIG = the MCU signal assigned to it, $NEXT = next device in a chain). "" = no connection.
   * Omitted: derived from functions (ground -> GND, power -> voltage_domain, i2c_* -> bus).
   */
  net: z.string().optional(),
})

export const PriceBreak = z.object({
  qty: z.number().int().positive(),
  unit_usd: z.number().nonnegative(),
})

export const SupportPart = z.object({
  catalog_id: z.string(),
  qty: z.number().int().positive(),
  purpose: z.string(),
  /** pin number -> net token, same token rules as Pin.net, "$X" resolving against the parent. */
  nets: z.record(z.string(), z.string()).optional(),
})

export const Part = z.object({
  id: z.string().regex(/^[a-z0-9_]+$/),
  mpn: z.string(),
  manufacturer: z.string(),
  lcsc: z.string().regex(/^C\d+$/).nullable(),
  category: z.enum([
    'mcu', 'sensor', 'display', 'audio', 'led', 'switch', 'connector',
    'regulator', 'transistor', 'resistor', 'capacitor', 'module', 'battery', 'charger', 'relay',
    'driver', 'crystal', 'memory', 'motor', 'speaker',
  ]),
  capability_tags: z.array(z.string()),
  description: z.string(),
  footprint: z.string(),
  pins: z.array(Pin),
  supply_voltage_min: z.number().nullable(),
  supply_voltage_max: z.number().nullable(),
  logic_voltage: z.number().nullable(),
  current_typ_mA: z.number().nonnegative().nullable(),
  current_max_mA: z.number().nonnegative().nullable(),
  output_current_max_mA: z.number().positive().nullable(),
  i2c_addresses: z.array(z.string().regex(/^0x[0-9a-f]{2}$/i)),
  dimensions_mm: Dimensions,
  value: z.string().nullable(),
  price_usd: z.array(PriceBreak).min(1),
  price_source: z.string(),
  price_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  datasheet_url: z.string().url(),
  arduino_library: z
    .object({ name: z.string(), version: z.string(), include: z.string(), init_snippet: z.string() })
    .nullable(),
  support_parts: z.array(SupportPart),
  /** The MCU signal this part needs, if any (e.g. a buzzer needs a PWM pin). */
  mcu_signal: z
    .object({
      name: z.string(), needs: z.enum(['gpio', 'pwm', 'adc']), chain: z.boolean(), direction: z.enum(['in', 'out']).default('out'),
      /** More MCU signals for the same part (e.g. an encoder's B phase); pins reference them as "$SIG.<suffix>". */
      extra: z.array(z.object({ suffix: z.string(), needs: z.enum(['gpio', 'pwm', 'adc']), direction: z.enum(['in', 'out']) })).default([]),
    })
    .nullable(),
  /** Mechanical role for the enclosure. */
  mech: z.object({
    feature: z.enum(['usb_c', 'display_window', 'vent', 'buzzer', 'button', 'led', 'antenna', 'optical', 'pir', 'cable', 'wheel', 'lens_bottom', 'key', 'stick', 'ir', 'speaker', 'card', 'knob', 'side_button']).nullable(),
    edge: z.enum(['any']).nullable(),
    /** Sits in the case but not on the PCB (e.g. a battery under the board). */
    off_board: z.boolean().optional(),
    mount_height_mm: z.number().nonnegative(),
    /** Visible opening the enclosure must leave (e.g. a display's active area), mm. */
    window_mm: z.object({ w: z.number().positive(), h: z.number().positive() }).optional(),
  }),
  notes: z.string(),
  /**
   * Firmware fragments for sensors: `read` runs every sample and assigns the readings,
   * which are globals declared from `readings`. Outputs are driven by the generic template.
   */
  firmware: z.object({
    read: z.string(),
    readings: z.array(z.object({ name: z.string(), label: z.string(), unit: z.string(), type: z.enum(['float', 'int', 'bool']) })),
  }).optional(),
  /** MCUs only: how to build firmware for it. */
  toolchain: z.object({
    fqbn: z.string(), pio_board: z.string(), pio_platform: z.string(),
    family: z.enum(['esp32', 'esp32s3', 'rp2040', 'nrf52']).default('esp32'),
    /** MCU current while the firmware sleeps between samples (light sleep; RAM kept), microamps. */
    sleep_uA: z.number().nonnegative().default(10),
  }).optional(),
  /** False until every field has been checked against the datasheet. */
  verified: z.boolean(),
  /** Fields still to be checked against the datasheet / distributor page. */
  verify_todo: z.array(z.string()),
})
export type Part = z.infer<typeof Part>
