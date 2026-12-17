import { describe, expect, it } from 'vitest'
import { generateFirmware, pinNumber } from '@/lib/firmware/generate'
import { assembleParts } from '@/lib/pipeline/assemble'
import { specDiff } from '@/lib/pipeline/edit'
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
