import { describe, expect, it } from 'vitest'
import { generateFirmware, pinNumber } from '@/lib/firmware/generate'
import { assembleParts } from '@/lib/pipeline/assemble'
import { specDiff } from '@/lib/pipeline/edit'
import { keyLayout, keyPins } from '@/lib/device/keyboard'
import { place } from '@/lib/pcb/place'
import { netlistStage, signalsFor } from '@/lib/pipeline/stages/netlist'
import { pinsNeeded } from '@/lib/pipeline/stages/parts'
import type { PartChoiceLLM, Spec } from '@/lib/schemas'

process.env.ALLOW_UNVERIFIED_PARTS = '1'
process.env.LLM_PROVIDERS = 'none'

const spec = (o: Partial<Spec> = {}): Spec => ({
  name: 'Gaming Mouse', summary: 's', functions: ['track_surface', 'button_input', 'scroll_wheel', 'hid_mouse'].map((id) => ({ id, rationale: 'asked' })) as Spec['functions'],
  inputs: [], outputs: [], power: { source: 'usb_c', target_runtime_hours: null }, connectivity: 'none',
  constraints: { max_size_mm: null, cost_ceiling_usd: null, environment: 'indoor' }, form_factor: 'mouse', bought_modules: [],
  parameters: [{ key: 'mouse_dpi', value: 3200, unit: 'dpi', rationale: 'asked' }], assumptions: [], open_questions: [], ...o,
})
const mouse: PartChoiceLLM = {
  mcu: { catalog_id: 'rp2040', rationale: 'native USB HID' },
  choices: [
    { functions: ['track_surface'], catalog_id: 'pmw3360_module', qty: 1, rationale: 'gaming sensor' },
    { functions: ['button_input'], catalog_id: 'mouse_switch_d2fc', qty: 3, rationale: 'left, right, middle' },
    { functions: ['scroll_wheel'], catalog_id: 'mouse_wheel_encoder', qty: 1, rationale: 'wheel' },
  ],
  unmet: [],
}
const ctx = { log: () => {} }

describe('a mouse', () => {
  const { parts } = assembleParts(spec(), mouse)
  const selection = { parts, alternatives: [], unmet: [], choice: mouse }

  it('needs the SPI bus, a chip select, three clicks and both wheel phases', () => {
    const names = signalsFor(selection).map((s) => s.name)
    expect(names).toEqual(expect.arrayContaining(['SPI_SCK', 'SPI_MOSI', 'SPI_MISO', 'MOUSE_CS', 'CLICK_1', 'CLICK_2', 'CLICK_3', 'WHEEL', 'WHEEL_B']))
    expect(pinsNeeded(mouse.choices)).toBe(1 + 3 + 2 + 3)
  })

  it('wires the RP2040 flash and crystal to the chip, and puts SPI on SPI-capable pins', async () => {
    const net = (await netlistStage.run(selection, ctx)).artifact
    const flash = net.nets.find((n) => n.connections.some((c) => c.pin === '56') && n.name.endsWith('_QSS'))
    expect(flash?.connections.length).toBeGreaterThanOrEqual(2)
    const sck = net.pin_map.find((p) => p.signal === 'SPI_SCK')!.mcu_pin
    expect(['GPIO2', 'GPIO6', 'GPIO18', 'GPIO22']).toContain(sck)
    expect(net.unassigned).toEqual([])
    expect(net.nets.every((n) => n.connections.length >= 2)).toBe(true)
  })

  it('becomes a USB mouse in firmware, at the asked resolution', async () => {
    const net = (await netlistStage.run(selection, ctx)).artifact
    const fw = generateFirmware(spec(), net)
    const ino = fw.files[0].content
    expect(ino).toContain('#include <Mouse.h>')
    expect(ino).toContain('Mouse.move(')
    expect(fw.files[1].content).toContain('#define MOUSE_CPI 3200')
    expect(fw.sim.hid).toBe('mouse')
    expect(fw.fqbn).toBe('rp2040:rp2040:rpipico')
  })
})

describe('pins and edits', () => {
  it('maps nRF52 port pins to Arduino numbers', () => {
    expect(pinNumber('P1.04')).toBe(36)
    expect(pinNumber('P0.31')).toBe(31)
    expect(pinNumber('GPIO12')).toBe(12)
  })
  it('describes what a chat edit changed', () => {
    const a = spec()
    const b = spec({ power: { source: 'lipo', target_runtime_hours: 40 }, functions: [...a.functions, { id: 'rgb_led', rationale: 'asked' }] })
    expect(specDiff(a, b)).toEqual(expect.arrayContaining(['+ rgb led', 'power: usb-c -> lipo']))
  })
})

describe('keyboards', () => {
  const kb = (n: number) => {
    const s = spec({ name: 'KB', functions: ['button_input', 'hid_keyboard', 'rgb_led'].map((id) => ({ id, rationale: 'asked' })) as Spec['functions'], form_factor: 'keypad', parameters: [] })
    const choice: PartChoiceLLM = { mcu: { catalog_id: 'rp2040', rationale: 'usb' }, choices: [
      { functions: ['button_input'], catalog_id: 'kailh_hotswap_mx', qty: n, rationale: 'keys' },
      { functions: ['rgb_led'], catalog_id: 'ws2812b_5050', qty: n, rationale: 'per-key rgb' }], unmet: [] }
    return { s, choice, ...assembleParts(s, choice) }
  }

  it('lays out a 60% ANSI board in 15u rows and a 12-key pad as a numpad', () => {
    const l = keyLayout(61)
    expect(l.name).toBe('60% ANSI')
    expect(l.keys).toHaveLength(61)
    for (let r = 0; r < 5; r++) expect(l.keys.filter((k) => k.row === r).reduce((s, k) => s + k.w, 0)).toBeCloseTo(15)
    expect(l.keys.find((k) => k.label === 'Space')!.w).toBeCloseTo(6.25)
    expect(keyLayout(12).keys.slice(0, 3).map((k) => k.label)).toEqual(['7', '8', '9'])
    expect(keyPins(61)).toBe(5 + 14)
  })

  it('wires 61 keys as a diode matrix and puts the LEDs under the switches', async () => {
    const { parts, choice } = kb(61)
    expect(parts.filter((p) => p.catalog_id === 'diode_1n4148w')).toHaveLength(61)
    expect(parts.filter((p) => p.catalog_id === 'ws2812b_2020')).toHaveLength(61)
    const net = (await netlistStage.run({ parts, alternatives: [], unmet: [], choice }, ctx)).artifact
    const sigs = net.pin_map.map((p) => p.signal)
    expect(sigs.filter((x) => /^ROW_/.test(x))).toHaveLength(5)
    expect(sigs.filter((x) => /^COL_/.test(x))).toHaveLength(14)
    expect(sigs.some((x) => /^KEY_/.test(x))).toBe(false)
    // The 3.3 V GPIO drives a 5 V buffer, and the buffer drives the first LED at 5 V.
    expect(sigs).toContain('LED_DATA')
    const buf = net.components.find((c) => c.catalog_id === 'sn74ahct1g125')!
    expect(buf.pins.find((p) => p.name === 'A')!.net).toBe('LED_DATA')
    const head = net.components.find((c) => c.catalog_id === 'ws2812b_2020')!
    expect(head.pins.find((p) => p.name === 'DIN')!.net).toBe('LED_DATA_5V')
    expect(buf.pins.find((p) => p.name === 'Y')!.net).toBe('LED_DATA_5V')
    const pl = place(net)
    expect(pl.layout).toBe('keyboard')
    const keys = pl.parts.filter((p) => p.role === 'key').sort((a, b) => a.x - b.x || a.y - b.y)
    // Neighbours in a row sit exactly one key pitch apart.
    const row = keys.filter((k) => Math.abs(k.y - keys[0].y) < 0.01)
    expect(row[1].x - row[0].x).toBeCloseTo(19.05)
    const fw = generateFirmware(spec({ functions: ['button_input', 'hid_keyboard'].map((id) => ({ id, rationale: 'a' })) as Spec['functions'] }), net)
    const ino = fw.files[0].content
    expect(ino).toContain('scanMatrix()')
    expect(fw.files[1].content).toContain('#define MATRIX_KEYS 61')
    expect(fw.files[1].content).toContain('KEY_BACKSPACE')
  })
})

describe('a mouse shell', () => {
  it('has clicks under the panels, a wheel and two thumb buttons', async () => {
    const five: PartChoiceLLM = { ...mouse, choices: mouse.choices.map((c) => (c.catalog_id === 'mouse_switch_d2fc' ? { ...c, qty: 5 } : c)) }
    const { parts } = assembleParts(spec(), five)
    expect(parts.filter((p) => p.catalog_id === 'side_switch_ra')).toHaveLength(2)
    const net = (await netlistStage.run({ parts, alternatives: [], unmet: [], choice: five }, ctx)).artifact
    const pl = place(net)
    expect(pl.layout).toBe('mouse')
    expect(pl.parts.filter((p) => p.role === 'click')).toHaveLength(2)
    expect(pl.parts.filter((p) => p.role === 'side')).toHaveLength(2)
    expect(pl.parts.some((p) => p.role === 'wheel')).toBe(true)
  })
})
