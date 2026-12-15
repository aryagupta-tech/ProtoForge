import { z } from 'zod'
import { Dimensions } from './common'

/**
 * A curated part. The LLM may only ever reference parts by `id`; every
 * electrical / mechanical number comes from here, never from the model.
 */
export const PinFunction = z.enum([
  'gpio', 'adc', 'pwm', 'i2c_sda', 'i2c_scl', 'spi', 'uart_tx', 'uart_rx',
  'usb_dp', 'usb_dm', 'power', 'ground', 'enable', 'strapping', 'avoid',
  'passive', 'data_in', 'data_out', 'cc', 'nc',
])

export const Pin = z.object({
  name: z.string(),
  number: z.string(),
  functions: z.array(PinFunction),
  voltage_domain: z.string().nullable(),
})

export const PriceBreak = z.object({
  qty: z.number().int().positive(),
  unit_usd: z.number().nonnegative(),
})

export const SupportPart = z.object({
  catalog_id: z.string(),
  qty: z.number().int().positive(),
  purpose: z.string(),
})

export const Part = z.object({
  id: z.string().regex(/^[a-z0-9_]+$/),
  mpn: z.string(),
  manufacturer: z.string(),
  lcsc: z.string().regex(/^C\d+$/).nullable(),
  category: z.enum([
    'mcu', 'sensor', 'display', 'audio', 'led', 'switch', 'connector',
    'regulator', 'transistor', 'resistor', 'capacitor', 'module',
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
  notes: z.string(),
  /** False until every field has been checked against the datasheet. */
  verified: z.boolean(),
  /** Fields still to be checked against the datasheet / distributor page. */
  verify_todo: z.array(z.string()),
})
export type Part = z.infer<typeof Part>
