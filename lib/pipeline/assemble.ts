/**
 * Deterministic part assembly: the model's pick (or the user's override of it) plus the
 * power path, datasheet support parts and I2C pull-ups. Pure, so a customized build can be
 * re-assembled at any time without asking the model again.
 */
import { getPart, mcuCandidates, usableParts } from '@/lib/catalog'
import { DIRECT_KEYS_MAX, keyLayout } from '@/lib/device/keyboard'
import type { Customization, Part, PartChoiceLLM, PartOption, PartSelection, SelectedPart, Spec } from '@/lib/schemas'

const REF_PREFIX: Record<Part['category'], string> = {
  mcu: 'U', sensor: 'U', regulator: 'U', module: 'M', display: 'DS', audio: 'BZ', led: 'D',
  switch: 'SW', connector: 'J', transistor: 'Q', resistor: 'R', capacitor: 'C', battery: 'BT', charger: 'U', relay: 'K',
  driver: 'U', crystal: 'Y', memory: 'U', motor: 'MOT', speaker: 'LS',
}
const prefixFor = (p: Part) => (p.capability_tags.includes('diode_signal') ? 'D' : REF_PREFIX[p.category])

const roleOf = (c: PartChoiceLLM['choices'][number]) => c.functions.join(' + ')

/** Catalog parts that can fill a role: every function it covers, same kind of part. */
export function choicesFor(role: string, spec: Spec): Part[] {
  if (role === 'mcu') { const m = mcuCandidates(spec); return m.length ? m : mcuCandidates(spec.connectivity) }
  const fns = role.split(' + ')
  const all = usableParts().filter((p) => p.category !== 'mcu' && fns.every((f) => p.capability_tags.includes(f)))
  // Only parts that suit this product: key switches on a keyboard, mouse switches on a mouse,
  // plain buttons elsewhere; a keyboard's LEDs are the small ones that sit under each switch.
  const has = (p: Part, t: string) => p.capability_tags.includes(t)
  let fit = all
  if (fns.includes('button_input'))
    fit = spec.form_factor === 'keypad' ? all.filter((p) => has(p, 'key_switch'))
      : spec.form_factor === 'mouse' ? all.filter((p) => has(p, 'mouse_click'))
      : all.filter((p) => !has(p, 'key_switch') && !has(p, 'mouse_click') && !has(p, 'side_button'))
  else if (fns.includes('scroll_wheel')) fit = all.filter(p => p.mech.feature === (spec.form_factor === 'mouse' ? 'wheel' : 'knob'))
  else if (fns.includes('rgb_led') && spec.form_factor === 'keypad') fit = all.filter((p) => has(p, 'under_key'))
  else if (fns.includes('rgb_led') && spec.power.source === 'lipo')
    fit = all.filter(p => (p.supply_voltage_min ?? Infinity) <= 3.5 && (p.supply_voltage_max ?? 0) >= 4.2)
  return fit.length ? fit : all
}

export function assembleParts(spec: Spec, choice: PartChoiceLLM, custom: Customization['parts'] = {}): Pick<PartSelection, 'parts' | 'options'> & { removed: string[] } {
  const counters = new Map<string, number>()
  const parts: SelectedPart[] = []
  const add = (
    catalog_id: string, role: string, rationale: string, source: SelectedPart['source'],
    parent: string | null = null, nets: Record<string, string> | null = null, support = true,
  ): string => {
    const p = getPart(catalog_id)
    const pre = prefixFor(p)
    const n = (counters.get(pre) ?? 0) + 1
    counters.set(pre, n)
    const ref = `${pre}${n}`
    parts.push({ ref, catalog_id, role, qty: 1, rationale, source, parent, nets })
    if (support) for (const s of p.support_parts)
      for (let i = 0; i < s.qty; i++)
        add(s.catalog_id, `${s.purpose} (${ref})`, `Required by ${p.mpn}: ${s.purpose}`, 'rule', ref, s.nets ?? null)
    return ref
  }
  const pick = (role: string, modelId: string): { id: string | null; user: boolean } => {
    if (!(role in custom)) return { id: modelId, user: false }
    const want = custom[role]
    if (want === null) return { id: null, user: true }
    const ok = want === modelId || choicesFor(role, spec).some((p) => p.id === want)
    return ok ? { id: want, user: want !== modelId } : { id: modelId, user: false }
  }

  const mcu = pick('mcu', choice.mcu.catalog_id)
  const mcuId = mcu.id ?? choice.mcu.catalog_id // the MCU cannot be removed
  add(mcuId, 'mcu', mcu.user ? `Your choice: ${getPart(mcuId).mpn}` : choice.mcu.rationale, mcu.user ? 'user' : 'llm')
  if (spec.power.source !== 'coin_cell') {
    add('usb_c_16p', 'power input', spec.power.source === 'lipo' ? 'USB-C input charges the LiPo cell' : 'USB-C power input (spec: USB-C powered)', 'rule')
    if (spec.power.source === 'lipo')
      add('mcp73831', 'LiPo charger', 'Charges the 500 mAh cell from USB-C at ~500 mA; the device runs from the cell', 'rule')
    // Worst-case 3.3 V load: every part at its peak (the MCU's radio only when the spec uses one).
    const mcuP = getPart(mcuId)
    const on3v3 = (p: Part) => p.pins.some((pin) => pin.functions.includes('power') && (pin.voltage_domain === '3V3' || pin.net === '3V3'))
    const load = (spec.connectivity !== 'none' ? mcuP.current_max_mA ?? 0 : mcuP.current_typ_mA ?? 0)
      + choice.choices.reduce((s, c) => { const p = getPart(c.catalog_id); return s + (on3v3(p) && p.category !== 'led' ? (p.current_max_mA ?? 0) * c.qty : 0) }, 0)
    if (spec.power.source !== 'lipo' && load > 600 * 0.8)
      add('ams1117_3v3', '3.3 V regulator', `VBUS 5 V -> 3.3 V rail: worst-case load ${Math.round(load)} mA needs the 1 A regulator`, 'rule')
    else
      add('ap2112k_3v3', '3.3 V regulator', spec.power.source === 'lipo' ? 'VBAT 3.7-4.2 V -> 3.3 V rail; 250 mV dropout' : 'VBUS 5 V -> 3.3 V rail for MCU and sensors; 600 mA rating', 'rule')
  }
  const removed: string[] = []
  const keyboard = choice.choices.some((c) => getPart(c.catalog_id).capability_tags.includes('key_switch'))
  const mouse = spec.form_factor === 'mouse'
  let clicks = 0
  let sides = 0
  for (const c of choice.choices) {
    const role = roleOf(c)
    const p = pick(role, c.catalog_id)
    if (!p.id) { removed.push(role); continue }
    for (let i = 0; i < c.qty; i++) {
      let id = p.id
      let why = p.user ? `Your choice: ${getPart(p.id).mpn}` : c.rationale
      // Per-key lighting on a keyboard: the small LED that fits the switch's LED window.
      if (keyboard && id === 'ws2812b_5050') { id = 'ws2812b_2020'; why = `${why} (2020 size, under each switch)` }
      // Under-key LEDs share a decoupling capacitor between four, as keyboard boards do.
      const shareCap = keyboard && getPart(id).capability_tags.includes('under_key') && i % 4 !== 0
      // A mouse has three clicks under the shell; further buttons become thumb buttons in the side wall.
      if (mouse && getPart(id).capability_tags.includes('button_input') && !getPart(id).capability_tags.includes('key_switch')) {
        const isClick = getPart(id).capability_tags.includes('mouse_click')
        if (isClick && clicks < 3) clicks++
        else if (sides < 2) { sides++; id = 'side_switch_ra'; why = `${sides === 1 ? 'Back' : 'Forward'} thumb button in the side wall` }
        else if (isClick) id = 'tact_switch_6x6'
      }
      add(id, role, why, p.user ? 'user' : 'llm', null, null, !shareCap)
    }
  }
  // Many keys share pins through a row/column matrix with one diode per key (column-to-row).
  const keys = parts.filter((p) => !p.parent && getPart(p.catalog_id).capability_tags.includes('key_switch'))
  if (keys.length > DIRECT_KEYS_MAX) {
    const layout = keyLayout(keys.length)
    keys.forEach((k, i) => {
      const pos = layout.keys[i]
      k.nets = { '1': '$D', '2': `COL_${pos.col + 1}` }
      add('diode_1n4148w', `matrix diode (${k.ref})`, `Key matrix: stops ghosting when several keys are held`, 'rule', k.ref, { '2': '$D', '1': `ROW_${pos.row + 1}` })
    })
  }
  // 5 V addressable LEDs need 0.7 x VDD = 3.5 V on DIN and a 3.3 V GPIO is below that:
  // a 5 V buffer with TTL inputs (2.0 V threshold) between the MCU and the first LED fixes it.
  const chainHead = parts.find((p) => { const q = getPart(p.catalog_id); return !p.parent && !!q.mcu_signal?.chain && (q.logic_voltage ?? 0) > 3.6 })
  if (chainHead) {
    const q = getPart(chainHead.catalog_id)
    const onCell = spec.power.source === 'lipo' && (q.supply_voltage_min ?? 9) <= 3.5
    const din = q.pins.find((pin) => pin.functions.includes('data_in'))
    if (!onCell && din) {
      const sig = q.mcu_signal!.name
      chainHead.nets = { ...(chainHead.nets ?? {}), [din.number]: `${sig}_5V` }
      add('sn74ahct1g125', 'LED data level shifter', `${q.mpn} needs 3.5 V on DIN at 5 V; this buffer lifts the 3.3 V GPIO signal to 5 V`, 'rule', null, { '2': sig, '4': `${sig}_5V` })
    }
  }
  const i2cDevices = parts.filter((p) => getPart(p.catalog_id).i2c_addresses.length > 0)
  if (i2cDevices.length) {
    const why = `I2C bus with ${i2cDevices.length} device${i2cDevices.length === 1 ? '' : 's'} needs pull-ups`
    add('res_4k7_0603', 'I2C SDA pull-up', why, 'rule', null, { '1': '3V3', '2': 'I2C_SDA' })
    add('res_4k7_0603', 'I2C SCL pull-up', why, 'rule', null, { '1': '3V3', '2': 'I2C_SCL' })
  }

  const option = (role: string, modelId: string, removable: boolean): PartOption => {
    const cur = role in custom ? custom[role] : modelId
    return {
      role, current: cur ?? null, model_pick: modelId, removable,
      // The model's own pick always stays on the list, even when it is not the usual part for this product.
      choices: [...new Map([...(role === 'mcu' ? [] : [getPart(modelId)]), ...choicesFor(role, spec)].map((p) => [p.id, p])).values()].map((p) => ({ id: p.id, mpn: p.mpn, description: p.description, unit_usd: p.price_usd[0].unit_usd, verified: p.verified })),
    }
  }
  const options = [option('mcu', choice.mcu.catalog_id, false), ...choice.choices.map((c) => option(roleOf(c), c.catalog_id, true))]
  return { parts, options, removed }
}
