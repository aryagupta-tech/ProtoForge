import { describe, expect, it } from 'vitest'
import { alarmRules } from '@/lib/firmware/generate'
import { assembleParts, choicesFor } from '@/lib/pipeline/assemble'
import type { PartChoiceLLM, Spec } from '@/lib/schemas'

process.env.ALLOW_UNVERIFIED_PARTS = '1'

const spec: Spec = {
  name: 'Desk monitor', summary: 's',
  functions: [{ id: 'sense_temperature', rationale: 'asked' }, { id: 'display_text', rationale: 'asked' }],
  inputs: [], outputs: [], power: { source: 'usb_c', target_runtime_hours: null }, connectivity: 'none',
  constraints: { max_size_mm: null, cost_ceiling_usd: null, environment: 'indoor' },
  parameters: [
    { key: 'co2_alert_ppm', value: 1000, unit: 'ppm', rationale: 'asked' },
    { key: 'co2_alert_hysteresis_ppm', value: 50, unit: 'ppm', rationale: 'no chatter' },
    { key: 'soil_moisture_min_percent', value: 30, unit: '%', rationale: 'dry' },
    { key: 'park_distance_cm', value: 30, unit: 'cm', rationale: 'asked' },
    { key: 'sample_interval_s', value: 5, unit: 's', rationale: 'rate' },
  ],
  form_factor: 'box', bought_modules: [], assumptions: [], open_questions: [],
}
const choice: PartChoiceLLM = {
  mcu: { catalog_id: 'esp32_c3_mini_1', rationale: 'only MCU' },
  choices: [
    { functions: ['sense_temperature', 'sense_humidity'], catalog_id: 'sht40', qty: 1, rationale: 'accurate' },
    { functions: ['display_text'], catalog_id: 'ssd1306_oled_module', qty: 1, rationale: 'small screen' },
  ],
  unmet: [],
}

describe('assembleParts', () => {
  it('reproduces the model pick with support parts when nothing is customized', () => {
    const { parts, options } = assembleParts(spec, choice)
    expect(parts.find((p) => p.role === 'mcu')?.catalog_id).toBe('esp32_c3_mini_1')
    expect(parts.some((p) => p.catalog_id === 'cap_100nf_0603' && p.parent)).toBe(true)
    expect(options?.map((o) => o.role)).toEqual(['mcu', 'sense_temperature + sense_humidity', 'display_text'])
  })

  it('swaps a part for an alternative that covers the same functions, rebuilding its support parts', () => {
    const { parts } = assembleParts(spec, choice, { 'sense_temperature + sense_humidity': 'bme280', mcu: 'esp32_c6_mini_1' })
    const sensor = parts.find((p) => p.role === 'sense_temperature + sense_humidity')!
    expect(sensor).toMatchObject({ catalog_id: 'bme280', source: 'user' })
    expect(parts.find((p) => p.role === 'mcu')).toMatchObject({ catalog_id: 'esp32_c6_mini_1', source: 'user' })
    expect(parts.filter((p) => p.parent === sensor.ref).length).toBeGreaterThan(0)
  })

  it('ignores a swap to a part that cannot do the job', () => {
    const { parts } = assembleParts(spec, choice, { display_text: 'bme280' })
    expect(parts.find((p) => p.role === 'display_text')?.catalog_id).toBe('ssd1306_oled_module')
  })

  it('leaves out a removed part and its support parts; the MCU cannot be removed', () => {
    const { parts, removed } = assembleParts(spec, choice, { display_text: null, mcu: null })
    expect(parts.some((p) => p.catalog_id === 'ssd1306_oled_module')).toBe(false)
    expect(removed).toEqual(['display_text'])
    expect(parts.some((p) => p.role === 'mcu')).toBe(true)
  })

  it('offers only parts that cover every function of a role', () => {
    const ids = choicesFor('sense_temperature + sense_humidity', spec).map((p) => p.id)
    expect(ids).toEqual(expect.arrayContaining(['sht40', 'bme280', 'scd40']))
    expect(ids).not.toContain('bh1750')
  })
})

describe('alarmRules', () => {
  it('keeps distance thresholds in millimetres while excluding hold times', () => {
    const parameters = [
      { key: 'distance_threshold_cm', value: 30, unit: 'cm', rationale: 'cue light' },
      { key: 'distance_hold_ms', value: 100, unit: 'ms', rationale: 'timing' },
    ]
    expect(alarmRules({ ...spec, parameters }, ['distanceMM'])).toEqual([
      { reading: 'distanceMM', op: '<', constant: 'DISTANCE_THRESHOLD_CM', value: 300, source: 'distance_threshold_cm' },
    ])
  })

  it('turns thresholds into rules and skips hysteresis and timing settings', () => {
    const rules = alarmRules(spec, ['co2ppm', 'soilPercent', 'distanceMM'])
    expect(rules.map((r) => `${r.reading} ${r.op} ${r.value}`)).toEqual(['co2ppm > 1000', 'soilPercent < 30', 'distanceMM < 300'])
  })
})

describe('replacements suit the product', () => {
  const ids = (form: Spec['form_factor'], role: string) => choicesFor(role, { ...spec, form_factor: form }).map((p) => p.id)
  it('offers key switches on a keyboard, mouse switches on a mouse and plain buttons elsewhere', () => {
    expect(ids('keypad', 'button_input')).toEqual(['kailh_hotswap_mx'])
    expect(ids('mouse', 'button_input')).toEqual(['mouse_switch_d2fc'])
    expect(ids('tag', 'button_input')).toEqual(['tact_switch_6x6'])
    expect(ids('keypad', 'rgb_led')).toEqual(['ws2812b_2020'])
    expect(ids('box', 'rgb_led')).toContain('ws2812b_5050')
  })
})
