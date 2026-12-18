import { getPart } from '@/lib/catalog'
import { generateStructured } from '@/lib/llm'
import { PinAssignmentLLM, type Net, type Netlist, type NetlistComponent, type Part, type PartSelection } from '@/lib/schemas'
import type { Stage } from '../types'

type Needs = 'gpio' | 'pwm' | 'adc' | 'i2c_sda' | 'i2c_scl' | 'spi_sck' | 'spi_mosi' | 'spi_miso'
interface Signal { name: string; needs: Needs; owner: string | null }

const SYSTEM = `You are an embedded hardware engineer assigning microcontroller pins to signals.
Choose ONLY from the candidate pins given, by exact name. Each signal gets a different pin.
Rules: a pin must list the capability the signal needs (pwm, adc, i2c_sda, i2c_scl, spi_sck, spi_mosi, spi_miso, gpio). When no candidate pin lists spi_*, any gpio pin can carry SPI. Never use a pin marked strapping.
Prefer keeping bus pins (I2C, SPI) on neighbouring pins and grouping related signals. Save adc pins for analog signals. One-line concrete rationale per assignment.`

function derivedNet(pin: Part['pins'][number]): string | null {
  if (pin.net !== undefined) return pin.net === '' ? null : pin.net
  if (pin.functions.includes('ground')) return 'GND'
  if (pin.functions.includes('power')) return pin.voltage_domain
  if (pin.functions.includes('i2c_sda')) return 'I2C_SDA'
  if (pin.functions.includes('i2c_scl')) return 'I2C_SCL'
  if (pin.functions.includes('usb_dp')) return 'USB_DP'
  if (pin.functions.includes('usb_dm')) return 'USB_DM'
  if (pin.functions.includes('cc')) return pin.name
  return null
}

/** Whether any part wires a pin to this bus net (an SPI display has no MISO, for example). */
const usesNet = (sel: PartSelection, net: string) => sel.parts.some((p) =>
  getPart(p.catalog_id).pins.some((pin) => pin.net === net) || Object.values(p.nets ?? {}).includes(net))

export function signalsFor(sel: PartSelection): Signal[] {
  const out: Signal[] = []
  const hasI2c = sel.parts.some((p) => getPart(p.catalog_id).i2c_addresses.length > 0)
  if (hasI2c) out.push({ name: 'I2C_SDA', needs: 'i2c_sda', owner: null }, { name: 'I2C_SCL', needs: 'i2c_scl', owner: null })
  for (const [name, needs] of [['SPI_SCK', 'spi_sck'], ['SPI_MOSI', 'spi_mosi'], ['SPI_MISO', 'spi_miso']] as const)
    if (usesNet(sel, name)) out.push({ name, needs, owner: null })
  // Matrix rows and columns (a keyboard's keys share them through diodes).
  const matrix = new Set<string>()
  for (const p of sel.parts) for (const n of Object.values(p.nets ?? {})) if (/^(ROW|COL)_\d+$/.test(n)) matrix.add(n)
  const order = (n: string) => (n.startsWith('ROW') ? 0 : 1000) + Number(n.split('_')[1])
  for (const n of [...matrix].sort((a, b) => order(a) - order(b))) out.push({ name: n, needs: 'gpio', owner: null })
  const byName = new Map<string, string[]>()
  for (const p of sel.parts) {
    const sig = getPart(p.catalog_id).mcu_signal
    if (!sig || p.parent) continue
    // Rewired into the matrix: no pin of its own.
    if (p.nets && Object.values(p.nets).some((n) => /^(ROW|COL)_\d+$/.test(n)) && !Object.values(p.nets).some((n) => n.startsWith('$SIG'))) continue
    if (sig.chain && byName.has(sig.name)) continue
    byName.set(sig.name, [...(byName.get(sig.name) ?? []), p.ref])
  }
  for (const [name, refs] of byName) {
    const sig = getPart(sel.parts.find((p) => p.ref === refs[0])!.catalog_id).mcu_signal!
    refs.forEach((r, i) => {
      const base = refs.length === 1 ? name : `${name}_${i + 1}`
      out.push({ name: base, needs: sig.needs, owner: r })
      for (const x of sig.extra ?? []) out.push({ name: `${base}_${x.suffix}`, needs: x.needs, owner: r })
    })
  }
  return out
}

function candidatePins(mcu: Part) {
  return mcu.pins.filter((p) => p.functions.includes('gpio') && !p.functions.includes('avoid'))
}

function fits(pin: Part['pins'][number], needs: Needs, mcu: Part) {
  if (needs === 'gpio') return pin.functions.includes('gpio')
  // MCUs with a pin matrix list no fixed SPI pins: any GPIO can carry SPI there.
  if (needs.startsWith('spi_') && !mcu.pins.some((p) => p.functions.includes(needs))) return pin.functions.includes('gpio')
  return pin.functions.includes(needs)
}

/** Deterministic fallback: most-constrained signal first, never strapping pins. Signals that do not fit are returned, not thrown. */
export function assignByRule(signals: Signal[], mcu: Part) {
  const free = candidatePins(mcu).filter((p) => !p.functions.includes('strapping'))
  const rank = (s: Signal) => (s.needs === 'gpio' ? 2 : s.needs === 'pwm' ? 1 : 0)
  const order = [...signals].sort((a, b) => rank(a) - rank(b))
  const assignments: { signal: string; mcu_pin: string; rationale: string }[] = []
  const missing: Signal[] = []
  for (const s of order) {
    // Prefer the least capable pin that fits, so scarce ADC and bus pins stay free.
    const ok = free.map((p, i) => ({ p, i })).filter(({ p }) => fits(p, s.needs, mcu)).sort((a, b) => a.p.functions.length - b.p.functions.length)
    if (!ok.length) { missing.push(s); continue }
    const { p, i } = ok[0]
    assignments.push({ signal: s.name, mcu_pin: p.name, rationale: `Free non-strapping pin with ${s.needs}` })
    free.splice(i, 1)
  }
  return { assignments, missing }
}

export const netlistStage: Stage<PartSelection, Netlist> = {
  id: 'netlist',
  version: 9,
  async run(sel, ctx) {
    const mcuSel = sel.parts.find((p) => getPart(p.catalog_id).category === 'mcu')
    if (!mcuSel) throw new Error('No MCU in the part selection')
    const mcu = getPart(mcuSel.catalog_id)
    const signals = signalsFor(sel)
    const cands = candidatePins(mcu)
    ctx.log(`${signals.length} signals to place on ${mcu.mpn}: ${signals.map((s) => s.name).join(', ')}`)

    let assignments: { signal: string; mcu_pin: string; rationale: string; source: 'llm' | 'rule' }[]
    let unassigned: string[] = []
    let provider: string | null = null
    const validate = (d: PinAssignmentLLM) => {
      const errs: string[] = []
      const used = new Set<string>()
      for (const s of signals) {
        const a = d.assignments.filter((x) => x.signal === s.name)
        if (a.length !== 1) { errs.push(`signal ${s.name} must be assigned exactly once (found ${a.length})`); continue }
        const pin = cands.find((p) => p.name === a[0].mcu_pin)
        if (!pin) errs.push(`${s.name}: "${a[0].mcu_pin}" is not a candidate pin. Allowed: ${cands.map((p) => p.name).join(', ')}`)
        else {
          if (!fits(pin, s.needs, mcu)) errs.push(`${s.name} needs ${s.needs}, but ${pin.name} has only ${pin.functions.join(', ')}`)
          if (pin.functions.includes('strapping')) errs.push(`${pin.name} is a strapping pin; pick another for ${s.name}`)
          if (used.has(pin.name)) errs.push(`${pin.name} is assigned twice`)
          used.add(pin.name)
        }
      }
      for (const a of d.assignments) if (!signals.some((s) => s.name === a.signal)) errs.push(`unknown signal ${a.signal}`)
      return errs
    }
    const byRule = () => {
      const r = assignByRule(signals, mcu)
      unassigned = r.missing.map((s) => s.name)
      if (unassigned.length) ctx.log(`not enough ${mcu.mpn} pins: ${unassigned.join(', ')} left unconnected`)
      return r.assignments.map((a) => ({ ...a, source: 'rule' as const }))
    }
    const usable = cands.filter((p) => !p.functions.includes('strapping')).length
    if (!signals.length) assignments = []
    else if (signals.length > usable) assignments = byRule()
    else {
      try {
        const r = await generateStructured({
          task: 'pins',
          schema: PinAssignmentLLM,
          system: SYSTEM,
          user: JSON.stringify({
            mcu: mcu.mpn,
            signals: signals.map((s) => ({ signal: s.name, needs: s.needs })),
            candidate_pins: cands.map((p) => ({ name: p.name, capabilities: p.functions })),
            notes: mcu.notes,
          }),
          log: ctx.log,
          validate,
        })
        assignments = r.data.assignments.map((a) => ({ ...a, source: 'llm' as const }))
        provider = `${r.provider}:${r.model}`
      } catch (e) {
        ctx.log(`model pin assignment unavailable (${(e as Error).message.split('\n')[0]}); assigning by rule`)
        assignments = byRule()
      }
    }
    for (const a of assignments) ctx.log(`${a.signal} -> ${a.mcu_pin}`)

    // ---- Deterministic net construction from catalog wiring rules ----
    const assigned = new Set(assignments.map((a) => a.signal))
    const pinToSignal = new Map(assignments.map((a) => [a.mcu_pin, a.signal]))
    const signalOfOwner = new Map(signals.filter((s) => s.owner && s.name === signals.find((x) => x.owner === s.owner)!.name).map((s) => [s.owner!, s.name]))
    // chains (e.g. WS2812B): order instances, link DOUT -> next DIN
    const chainPrev = new Map<string, string>()
    const chainNext = new Map<string, string>()
    const chains = new Map<string, string[]>()
    for (const p of sel.parts) {
      const sig = getPart(p.catalog_id).mcu_signal
      if (sig?.chain && !p.parent) chains.set(sig.name, [...(chains.get(sig.name) ?? []), p.ref])
    }
    for (const [name, refs] of chains) {
      refs.forEach((r, i) => {
        if (i > 0) chainPrev.set(r, refs[i - 1])
        if (i < refs.length - 1) chainNext.set(r, refs[i + 1])
        if (i === 0) signalOfOwner.set(r, name)
      })
    }

    // On battery power the regulator (and its input capacitor) is fed from VBAT, not VBUS.
    const battery = sel.parts.some((p) => getPart(p.catalog_id).category === 'charger')
    const regRefs = new Set(sel.parts.filter((p) => getPart(p.catalog_id).category === 'regulator').map((p) => p.ref))
    // 5 V parts that also run across a LiPo's 3.5-4.2 V range (e.g. WS2812B) are fed from the cell,
    // so they keep working unplugged. Relays and servos need real 5 V and stay on VBUS.
    const cellPowered = new Set(sel.parts.filter((p) => {
      const part = getPart(p.catalog_id)
      return !p.parent && part.category !== 'regulator' && part.category !== 'charger' && part.category !== 'connector'
        && part.supply_voltage_min !== null && part.supply_voltage_min <= 3.5 && (part.supply_voltage_max ?? 0) >= 4.2
        && part.pins.some((pin) => pin.net === 'VBUS' || pin.voltage_domain === 'VBUS')
    }).map((p) => p.ref))
    const resolve = (token: string | null, owner: string): string | null => {
      if (!token) return null
      if (battery && token === 'VBUS' && (regRefs.has(owner) || cellPowered.has(owner))) return 'VBAT'
      if (!token.startsWith('$')) return token
      if (token === '$SIG') {
        const prev = chainPrev.get(owner)
        if (prev) return `${prev}_DOUT`
        const s = signalOfOwner.get(owner)
        return s && assigned.has(s) ? s : null
      }
      if (token.startsWith('$SIG.')) {
        const base = signalOfOwner.get(owner)
        const s = base ? `${base}_${token.slice(5)}` : null
        return s && assigned.has(s) ? s : null
      }
      if (token === '$NEXT') return chainNext.has(owner) ? `${owner}_DOUT` : null
      return `${owner}_${token.slice(1)}`
    }

    const nets = new Map<string, { ref: string; pin: string }[]>()
    const components: NetlistComponent[] = []
    for (const p of sel.parts) {
      const part = getPart(p.catalog_id)
      const owner = p.parent ?? p.ref
      const pins = part.pins.map((pin) => {
        let net: string | null
        if (p.ref === mcuSel.ref && pinToSignal.has(pin.name)) net = pinToSignal.get(pin.name)!
        // An MCU GPIO that can carry a bus is not on it: only assigned pins connect.
        else if (p.ref === mcuSel.ref && pin.net === undefined && pin.functions.includes('gpio')) net = null
        else if (p.nets && p.nets[pin.number] !== undefined) net = resolve(p.nets[pin.number], owner)
        // A support part's own "$X" tokens (an RP2040's flash and crystal) join its parent's local nets.
        else net = resolve(derivedNet(pin), owner)
        if (net) nets.set(net, [...(nets.get(net) ?? []), { ref: p.ref, pin: pin.number }])
        return { number: pin.number, name: pin.name, net }
      })
      components.push({ ref: p.ref, catalog_id: p.catalog_id, mpn: part.mpn, value: part.value, role: p.role, category: part.category, parent: p.parent, pins })
    }

    const warnings: string[] = []
    if (unassigned.length) warnings.push(`${mcu.mpn} ran out of pins: ${unassigned.join(', ')} not connected`)
    const kind = (n: string): Net['kind'] =>
      n === 'GND' ? 'ground' : n === '3V3' || n === 'VBUS' || n === 'VBAT' ? 'power' : /^(I2C|USB|SPI)_/.test(n) ? 'bus' : 'signal'
    const netList: Net[] = []
    for (const [name, conns] of nets) {
      if (conns.length < 2) {
        warnings.push(`net ${name} has a single connection (${conns[0].ref}.${conns[0].pin}) and is left unconnected`)
        // Drop the dangling net from the pin too, so the board router is not asked to route it.
        const pin = components.find((c) => c.ref === conns[0].ref)?.pins.find((x) => x.number === conns[0].pin)
        if (pin) pin.net = null
        continue
      }
      netList.push({ name, kind: kind(name), connections: conns })
    }
    ctx.log(`${netList.length} nets across ${components.length} components`)
    return {
      artifact: { components, nets: netList, pin_map: assignments, mcu_ref: mcuSel.ref, warnings, unassigned },
      provider,
    }
  },
}
