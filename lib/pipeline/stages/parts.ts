import { candidatesFor, getPart, mcuCandidates, partSummary } from '@/lib/catalog'
import { generateStructured } from '@/lib/llm'
import { PartChoiceLLM, type FunctionId, type Part, type PartSelection, type SelectedPart, type Spec } from '@/lib/schemas'
import type { Stage } from '../types'

/** Functions provided by the MCU itself rather than a separate part. */
const MCU_FUNCTIONS: FunctionId[] = ['wifi', 'ble']

const REF_PREFIX: Record<Part['category'], string> = {
  mcu: 'U', sensor: 'U', regulator: 'U', module: 'M', display: 'DS', audio: 'BZ', led: 'D',
  switch: 'SW', connector: 'J', transistor: 'Q', resistor: 'R', capacitor: 'C', battery: 'BT', charger: 'U', relay: 'K',
}

function prefixFor(p: Part): string {
  if (p.capability_tags.includes('diode_signal')) return 'D'
  return REF_PREFIX[p.category]
}

const SYSTEM = `You are a hardware engineer choosing parts for a device. You may ONLY choose parts from the candidate lists you are given, by their exact catalog_id. Never invent a part.

Rules:
- Pick exactly one MCU from the MCU candidates.
- Cover every required function. One part may cover several functions (list all of them in "functions"), but only functions listed in that part's capabilities.
- Prefer the fewest parts, then accuracy for the user's stated needs, then cost.
- If no candidate can meet a function, put it in "unmet" with the reason. Do not force a bad fit.
- Electrical compatibility (logic levels, supply rails, current budget) is checked afterwards by code, which adds fixes. Never mark a function unmet for that reason: choose the part and mention the concern in its rationale.
- Battery (LiPo) devices: parts that run between 3.5 and 4.2 V (e.g. WS2812B) are powered from the cell automatically. Relays and servos need USB 5 V and stop when unplugged; avoid them on battery unless the user asked for them.
- Prefer one combined sensor over two when it covers the functions with adequate accuracy (e.g. BME280 for temperature + humidity + pressure).
- qty: the number of instances the user asked for (e.g. "4 keys" = 4 switches; "an LED under each key" = 4 LEDs).
- Rationale: one line, concrete (e.g. "SHT40: +/-0.2 C accuracy, I2C, 3.3 V, $1.60").
- Do not add power, regulator, passive or support parts. They are added automatically.`

export const partsStage: Stage<Spec, PartSelection> = {
  id: 'parts',
  version: 6,
  async run(spec, ctx) {
    const unmet: PartSelection['unmet'] = []

    if (spec.power.source === 'coin_cell') {
      // Deterministic refusal: a coin cell cannot supply an ESP32's current peaks.
      unmet.push({ requirement: 'power source coin_cell', reason: 'a CR2032 delivers a few mA; the ESP32-class MCUs in the catalog peak at hundreds of mA. Use a LiPo cell (supported) or USB-C power' })
    }

    const required = spec.functions.map((f) => f.id).filter((f) => !MCU_FUNCTIONS.includes(f))
    const candidates = new Map<FunctionId, Part[]>()
    for (const fn of required) {
      const c = candidatesFor(fn)
      if (c.length) candidates.set(fn, c)
      else unmet.push({ requirement: fn, reason: 'no catalog part provides this function' })
    }
    const mcus = mcuCandidates(spec.connectivity)
    if (!mcus.length) throw new Error(`No catalog MCU supports connectivity "${spec.connectivity}"`)

    const allowedIds = new Set([...candidates.values()].flat().map((p) => p.id))
    const mcuIds = new Set(mcus.map((p) => p.id))
    const needed = [...candidates.keys()]

    const user = JSON.stringify(
      {
        device: { name: spec.name, summary: spec.summary, power: spec.power, constraints: spec.constraints, parameters: spec.parameters },
        required_functions: needed,
        mcu_candidates: mcus.map(partSummary),
        candidates_by_function: Object.fromEntries([...candidates].map(([fn, ps]) => [fn, ps.map(partSummary)])),
      },
      null,
      1,
    )

    const r = await generateStructured({
      task: 'parts',
      schema: PartChoiceLLM,
      system: SYSTEM,
      user,
      log: ctx.log,
      validate: (d) => {
        const errs: string[] = []
        if (!mcuIds.has(d.mcu.catalog_id)) errs.push(`mcu.catalog_id "${d.mcu.catalog_id}" is not one of: ${[...mcuIds].join(', ')}`)
        for (const c of d.choices) {
          if (!allowedIds.has(c.catalog_id)) {
            errs.push(`choices: "${c.catalog_id}" is not a candidate. Allowed: ${[...allowedIds].join(', ')}`)
            continue
          }
          const tags = getPart(c.catalog_id).capability_tags
          for (const fn of c.functions)
            if (!tags.includes(fn)) errs.push(`choices: ${c.catalog_id} cannot provide "${fn}" (capabilities: ${tags.join(', ')})`)
        }
        const covered = new Set([...d.choices.flatMap((c) => c.functions), ...d.unmet.map((u) => u.function)])
        for (const fn of needed) if (!covered.has(fn)) errs.push(`function "${fn}" is neither covered by a choice nor listed in unmet`)
        return errs
      },
    })
    const choice = r.data
    ctx.log(`parts chosen by ${r.provider} (${r.model}) in ${r.attempts} attempt(s)`)

    // ---- Deterministic assembly: refs, power path, support parts. ----
    const counters = new Map<string, number>()
    const parts: SelectedPart[] = []
    const add = (
      catalog_id: string, role: string, rationale: string, source: 'llm' | 'rule',
      parent: string | null = null, nets: Record<string, string> | null = null,
    ): string => {
      const p = getPart(catalog_id)
      const pre = prefixFor(p)
      const n = (counters.get(pre) ?? 0) + 1
      counters.set(pre, n)
      const ref = `${pre}${n}`
      parts.push({ ref, catalog_id, role, qty: 1, rationale, source, parent, nets })
      // Datasheet-mandated support parts for this instance (recursive).
      for (const s of p.support_parts)
        for (let i = 0; i < s.qty; i++)
          add(s.catalog_id, `${s.purpose} (${ref})`, `Required by ${p.mpn}: ${s.purpose}`, 'rule', ref, s.nets ?? null)
      return ref
    }

    add(choice.mcu.catalog_id, 'mcu', choice.mcu.rationale, 'llm')
    if (spec.power.source !== 'coin_cell') {
      add('usb_c_16p', 'power input', spec.power.source === 'lipo' ? 'USB-C input charges the LiPo cell' : 'USB-C power input (spec: USB-C powered)', 'rule')
      if (spec.power.source === 'lipo')
        add('mcp73831', 'LiPo charger', 'Charges the 500 mAh cell from USB-C at ~500 mA; the device runs from the cell', 'rule')
      add('ap2112k_3v3', '3.3 V regulator', spec.power.source === 'lipo' ? 'VBAT 3.7-4.2 V -> 3.3 V rail; 250 mV dropout' : 'VBUS 5 V -> 3.3 V rail for MCU and sensors; 600 mA rating', 'rule')
    }
    for (const c of choice.choices)
      for (let i = 0; i < c.qty; i++) add(c.catalog_id, c.functions.join(' + '), c.rationale, 'llm')

    const i2cDevices = parts.filter((p) => getPart(p.catalog_id).i2c_addresses.length > 0)
    if (i2cDevices.length) {
      const why = `I2C bus with ${i2cDevices.length} device${i2cDevices.length === 1 ? '' : 's'} needs pull-ups`
      add('res_4k7_0603', 'I2C SDA pull-up', why, 'rule', null, { '1': '3V3', '2': 'I2C_SDA' })
      add('res_4k7_0603', 'I2C SCL pull-up', why, 'rule', null, { '1': '3V3', '2': 'I2C_SCL' })
    }

    const alternatives = [...candidates].map(([fn, ps]) => ({ role: fn, catalog_ids: ps.map((p) => p.id) }))
    for (const u of choice.unmet) unmet.push({ requirement: u.function, reason: u.reason })

    return { artifact: { parts, alternatives, unmet }, provider: `${r.provider}:${r.model}` }
  },
}
