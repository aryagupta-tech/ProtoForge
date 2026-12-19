import { keyPins } from '@/lib/device/keyboard'
import { candidatesFor, freePins, getPart, MCU_FUNCTIONS, mcuCandidates, mcuNeeds, partSummary, signalCount } from '@/lib/catalog'
import { generateStructured } from '@/lib/llm'
import { PartChoiceLLM, type FunctionId, type Part, type PartSelection, type Spec } from '@/lib/schemas'
import { assembleParts, choicesFor } from '../assemble'
import type { Stage } from '../types'

export interface PartsInput {
  spec: Spec
  /** The previous design's pick, when this build is an edit of it: keep what still fits. */
  previous: PartChoiceLLM | null
}

const SYSTEM = `You are a hardware engineer choosing parts for a device. You may ONLY choose parts from the candidate lists you are given, by their exact catalog_id. Never invent a part.

Rules:
- Pick exactly one MCU from the MCU candidates. Its free_gpio must cover the sum of mcu_pins_needed x qty of your choices (plus 2 for an I2C bus and 3 for an SPI bus if any chosen part uses one). Prefer the cheaper MCU when both fit.
- Cover every required function. One part may cover several functions (list all of them in "functions"), but only functions listed in that part's capabilities.
- Prefer the fewest parts, then accuracy for the user's stated needs, then cost.
- If no candidate can meet a function, put it in "unmet" with the reason. Do not force a bad fit.
- Electrical compatibility (logic levels, supply rails, current budget) is checked afterwards by code, which adds fixes. Never mark a function unmet for that reason: choose the part and mention the concern in its rationale.
- Battery (LiPo) devices: parts that run between 3.5 and 4.2 V (e.g. WS2812B) are powered from the cell automatically. Relays and servos need USB 5 V and stop when unplugged; avoid them on battery unless the user asked for them.
- Prefer one combined sensor over two when it covers the functions with adequate accuracy (e.g. BME280 for temperature + humidity + pressure).
- qty: the number of instances the user asked for or the product obviously needs (a mouse has 3 clicks: left, right, wheel; "4 keys" = 4 switches; "an LED under each key" = 4 LEDs).
- Mice use mouse micro switches for clicks; keyboards and macro pads use mechanical key switches; other devices use tactile buttons.
- Keyboards: key switch qty = the key_count parameter exactly; per-key RGB = one addressable LED per key. Up to 16 keys get a pin each; more keys are wired as a diode matrix automatically and need only rows + columns pins (61 keys: 20 pins, 48 keys: 16), not one pin per key.
- Mice: mouse micro switch qty = the button_count parameter (a gaming mouse: 5). The first three are the left, right and middle clicks; the rest become thumb buttons in the side wall automatically.
- Every other product (a remote, a gamepad, a tracker): tactile button qty = the button_count parameter when the spec has one.
- If a previous design is given, keep its parts unless the new requirements need a change.
- Rationale: one line, concrete (e.g. "SHT40: +/-0.2 C accuracy, I2C, 3.3 V, $1.60").
- Do not add power, regulator, passive or support parts. They are added automatically.`

/** Rough MCU pin demand of a choice: each part's signals, plus shared buses. */
export function pinsNeeded(choices: PartChoiceLLM['choices']): number {
  let n = 0
  let i2c = false
  let spi = false
  let keys = 0
  for (const c of choices) {
    const p = getPart(c.catalog_id)
    if (p.capability_tags.includes('key_switch')) { keys += c.qty; continue }
    n += signalCount(p) * c.qty
    if (p.i2c_addresses.length) i2c = true
    if (p.pins.some((pin) => pin.net?.startsWith('SPI_'))) spi = true
  }
  return n + keyPins(keys) + (i2c ? 2 : 0) + (spi ? 3 : 0)
}

/** Deterministic fallback prioritizes shared sensors, electrical fit and cost. */
function ruleChoice(spec: Spec, needed: FunctionId[], candidates: Map<FunctionId, Part[]>, mcus: Part[]): PartChoiceLLM {
  const cheap = (ps: Part[]) => [...ps].sort((a, b) => a.price_usd[0].unit_usd - b.price_usd[0].unit_usd)[0]
  // Cover related readings with one sensor. Prefer the most capable part for
  // this request, then price. A second copy often has the same fixed I2C address.
  const remaining = new Set(needed)
  const choices: PartChoiceLLM['choices'] = []
  while (remaining.size) {
    const pool = [...remaining].flatMap(fn => candidates.get(fn)!)
    const covers = (p: Part) => [...remaining].filter(fn => candidates.get(fn)!.includes(p))
    const most = Math.max(...pool.map(p => covers(p).length))
    const p = cheap(pool.filter(p => covers(p).length === most))
    const functions = covers(p)
    for (const id of functions) remaining.delete(id)
    const fn = functions[0]
    const param = (re: RegExp) => spec.parameters.find((q) => re.test(q.key))?.value
    const keys = Math.round(param(/^key_?count|^keys$/i) ?? 12)
    // An asked-for button count holds for any product (a remote's buttons, a gamepad's), capped at 16.
    const buttons = param(/button_?count/i)
    const qty = fn === 'button_input' ? (spec.form_factor === 'keypad' ? keys : Math.max(1, Math.min(16, Math.round(buttons ?? (spec.form_factor === 'mouse' ? 3 : 1)))))
      : fn === 'rgb_led' && spec.form_factor === 'keypad' ? keys : 1
    choices.push({ functions, catalog_id: p.id, qty, rationale: `${p.mpn} covers ${functions.join(', ').replace(/_/g, ' ')}` })
  }
  const need = pinsNeeded(choices)
  // On a battery, a low-power MCU when one has the required capabilities.
  const pool = spec.power.source === 'lipo' && mcus.some((m) => m.capability_tags.includes('low_power')) ? mcus.filter((m) => m.capability_tags.includes('low_power')) : mcus
  const mcu = cheap(pool.filter((m) => freePins(m) >= need)) ?? cheap(pool)
  return { mcu: { catalog_id: mcu.id, rationale: `Cheapest MCU with the required capabilities and ${freePins(mcu)} free pins` }, choices, unmet: [] }
}

export const partsStage: Stage<PartsInput, PartSelection> = {
  id: 'parts',
  version: 16,
  async run({ spec, previous }, ctx) {
    const unmet: PartSelection['unmet'] = []

    if (spec.power.source === 'coin_cell') {
      // Deterministic refusal: a coin cell cannot supply an ESP32's current peaks.
      unmet.push({ requirement: 'power source coin_cell', reason: 'a CR2032 delivers a few mA; the MCUs in the catalog peak at tens to hundreds of mA. Use a LiPo cell (supported) or USB-C power' })
    }

    const required = spec.functions.map((f) => f.id).filter((f) => !MCU_FUNCTIONS.includes(f))
    const candidates = new Map<FunctionId, Part[]>()
    for (const fn of required) {
      const compatible = choicesFor(fn, spec)
      const c = candidatesFor(fn).filter(p => compatible.some(q => p.id === q.id))
      if (c.length) candidates.set(fn, c)
      else unmet.push({ requirement: fn, reason: 'no catalog part provides this function yet' })
    }
    let mcus = mcuCandidates(spec)
    if (!mcus.length) {
      const needs = mcuNeeds(spec)
      unmet.push({ requirement: `MCU with ${needs.join(' + ')}`, reason: `no catalog MCU has all of ${needs.join(', ')}; using the closest one` })
      mcus = mcuCandidates(spec.connectivity)
      if (!mcus.length) mcus = mcuCandidates('none')
    }

    const allowedIds = new Set([...candidates.values()].flat().map((p) => p.id))
    const mcuIds = new Set(mcus.map((p) => p.id))
    const needed = [...candidates.keys()]

    const user = JSON.stringify(
      {
        device: { name: spec.name, summary: spec.summary, form_factor: spec.form_factor, power: spec.power, constraints: spec.constraints, parameters: spec.parameters },
        required_functions: needed,
        mcu_must_support: mcuNeeds(spec),
        mcu_candidates: mcus.map(partSummary),
        candidates_by_function: Object.fromEntries([...candidates].map(([fn, ps]) => [fn, ps.map(partSummary)])),
        ...(previous ? { previous_design: previous } : {}),
      },
      null,
      1,
    )

    let choice: PartChoiceLLM
    let provider: string | null = null
    try {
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
            if (c.functions.some(fn => !candidates.get(fn)?.some(p => p.id === c.catalog_id)))
              errs.push(`Choose a listed candidate for each requested function of ${c.catalog_id}`)
            if (getPart(c.catalog_id).i2c_addresses.length && (c.qty > 1 || d.choices.some(other => other !== c && other.catalog_id === c.catalog_id)))
              errs.push(`Use one ${c.catalog_id} for all its readings to avoid an I2C address conflict`)
            for (const fn of c.functions)
              if (!tags.includes(fn)) errs.push(`choices: ${c.catalog_id} cannot provide "${fn}" (capabilities: ${tags.join(', ')})`)
          }
          const covered = new Set([...d.choices.flatMap((c) => c.functions), ...d.unmet.map((u) => u.function)])
          for (const fn of needed) if (!covered.has(fn)) errs.push(`function "${fn}" is neither covered by a choice nor listed in unmet`)
          if (mcuIds.has(d.mcu.catalog_id) && d.choices.every((c) => allowedIds.has(c.catalog_id))) {
            const need = pinsNeeded(d.choices)
            const have = freePins(getPart(d.mcu.catalog_id))
            const bigger = mcus.filter((m) => freePins(m) >= need).map((m) => m.id)
            if (need > have && bigger.length) errs.push(`the choices need ${need} MCU pins but ${d.mcu.catalog_id} has ${have} free; pick one of: ${bigger.join(', ')}`)
          }
          return errs
        },
      })
      choice = r.data
      provider = `${r.provider}:${r.model}`
      ctx.log(`parts chosen by ${r.provider} (${r.model}) in ${r.attempts} attempt(s)`)
    } catch (e) {
      ctx.log(`model part choice unavailable (${(e as Error).message.split('\n')[0]}); choosing by rule`)
      choice = ruleChoice(spec, needed, candidates, mcus)
    }

    // ---- Deterministic assembly: refs, power path, support parts. ----
    const { parts, options } = assembleParts(spec, choice)
    const alternatives = [...candidates].map(([fn, ps]) => ({ role: fn, catalog_ids: ps.map((p) => p.id) }))
    for (const u of choice.unmet) unmet.push({ requirement: u.function, reason: u.reason })

    return { artifact: { parts, alternatives, unmet, choice, options }, provider }
  },
}
