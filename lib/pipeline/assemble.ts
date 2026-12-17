/**
 * Deterministic part assembly: the model's pick (or the user's override of it) plus the
 * power path, datasheet support parts and I2C pull-ups. Pure, so a customized build can be
 * re-assembled at any time without asking the model again.
 */
import { getPart, mcuCandidates, usableParts } from '@/lib/catalog'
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
  return usableParts().filter((p) => p.category !== 'mcu' && fns.every((f) => p.capability_tags.includes(f)))
}

export function assembleParts(spec: Spec, choice: PartChoiceLLM, custom: Customization['parts'] = {}): Pick<PartSelection, 'parts' | 'options'> & { removed: string[] } {
  const counters = new Map<string, number>()
  const parts: SelectedPart[] = []
  const add = (
    catalog_id: string, role: string, rationale: string, source: SelectedPart['source'],
    parent: string | null = null, nets: Record<string, string> | null = null,
  ): string => {
    const p = getPart(catalog_id)
    const pre = prefixFor(p)
    const n = (counters.get(pre) ?? 0) + 1
    counters.set(pre, n)
    const ref = `${pre}${n}`
    parts.push({ ref, catalog_id, role, qty: 1, rationale, source, parent, nets })
    for (const s of p.support_parts)
      for (let i = 0; i < s.qty; i++)
        add(s.catalog_id, `${s.purpose} (${ref})`, `Required by ${p.mpn}: ${s.purpose}`, 'rule', ref, s.nets ?? null)
    return ref
  }
  const pick = (role: string, modelId: string): { id: string | null; user: boolean } => {
    if (!(role in custom)) return { id: modelId, user: false }
    const want = custom[role]
    if (want === null) return { id: null, user: true }
    const ok = choicesFor(role, spec).some((p) => p.id === want)
    return ok ? { id: want, user: want !== modelId } : { id: modelId, user: false }
  }

  const mcu = pick('mcu', choice.mcu.catalog_id)
  const mcuId = mcu.id ?? choice.mcu.catalog_id // the MCU cannot be removed
  add(mcuId, 'mcu', mcu.user ? `Your choice: ${getPart(mcuId).mpn}` : choice.mcu.rationale, mcu.user ? 'user' : 'llm')
  if (spec.power.source !== 'coin_cell') {
    add('usb_c_16p', 'power input', spec.power.source === 'lipo' ? 'USB-C input charges the LiPo cell' : 'USB-C power input (spec: USB-C powered)', 'rule')
    if (spec.power.source === 'lipo')
      add('mcp73831', 'LiPo charger', 'Charges the 500 mAh cell from USB-C at ~500 mA; the device runs from the cell', 'rule')
    add('ap2112k_3v3', '3.3 V regulator', spec.power.source === 'lipo' ? 'VBAT 3.7-4.2 V -> 3.3 V rail; 250 mV dropout' : 'VBUS 5 V -> 3.3 V rail for MCU and sensors; 600 mA rating', 'rule')
  }
  const removed: string[] = []
  for (const c of choice.choices) {
    const role = roleOf(c)
    const p = pick(role, c.catalog_id)
    if (!p.id) { removed.push(role); continue }
    for (let i = 0; i < c.qty; i++) add(p.id, role, p.user ? `Your choice: ${getPart(p.id).mpn}` : c.rationale, p.user ? 'user' : 'llm')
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
      choices: choicesFor(role, spec).map((p) => ({ id: p.id, mpn: p.mpn, description: p.description, unit_usd: p.price_usd[0].unit_usd, verified: p.verified })),
    }
  }
  const options = [option('mcu', choice.mcu.catalog_id, false), ...choice.choices.map((c) => option(roleOf(c), c.catalog_id, true))]
  return { parts, options, removed }
}
