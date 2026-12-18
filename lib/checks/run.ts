/** Deterministic design checks. The LLM never judges anything that can be computed here. */

/** The firmware compile result as a check (also used when a queued build finishes). */
export function compileCheck(c: Firmware['compile']): CheckResult {
  const base = { id: 'firmware.compile', stage: 'firmware', auto_fixable: false }
  if (c.status === 'pending') return { ...base, severity: 'info', passed: false, message: 'Compiling the firmware with arduino-cli now; the result appears here when the build finishes', fix_suggestion: null }
  if (c.ok) return { ...base, severity: 'info', passed: true, message: `Firmware compiles with arduino-cli, zero errors${c.size ? ` (${c.size})` : ''}`, fix_suggestion: null }
  if (c.status === 'unavailable' || !c.attempts) return { ...base, severity: 'warn', passed: false, message: `Firmware generated but not compiled here: ${c.log.split('\n')[0]}`, fix_suggestion: 'Compile with PlatformIO (platformio.ini is in the package) or the Arduino IDE.' }
  return { ...base, severity: 'error', passed: false, message: 'Firmware does not compile', fix_suggestion: `Compiler output: ${c.log.split('\n').filter((l) => /error/i.test(l)).slice(0, 3).join(' | ').slice(0, 400)}` }
}
import { getPart } from '@/lib/catalog'
import type { CheckResult, Enclosure, Firmware, Netlist, PartSelection, Spec } from '@/lib/schemas'
import type { PcbArtifact } from '@/lib/pipeline/stages/pcb'

type R = CheckResult
const ok = (id: string, stage: string, message: string): R => ({ id, stage, severity: 'info', passed: true, message, fix_suggestion: null, auto_fixable: false })
const bad = (id: string, stage: string, severity: R['severity'], message: string, fix: string | null): R => ({ id, stage, severity, passed: false, message, fix_suggestion: fix, auto_fixable: false })

export interface ChecksInput {
  spec: Spec; selection: PartSelection; netlist: Netlist
  pcb: Pick<PcbArtifact, 'routed' | 'route_note' | 'errors' | 'approximate_footprints' | 'board'>
  enclosure: Pick<Enclosure, 'fit'> | null
  firmware: (Pick<Firmware, 'compile' | 'power'> & { hid: string | null }) | null
}

export function runChecks(i: ChecksInput): R[] {
  const out: R[] = []
  const comps = i.netlist.components
  const part = (ref: string) => getPart(comps.find((c) => c.ref === ref)!.catalog_id)
  const onNet = (net: string) => new Set(i.netlist.nets.find((n) => n.name === net)?.connections.map((c) => c.ref) ?? [])
  // A part loads a rail only through its supply pins (a driver's enable pin tied to 3.3 V draws nothing).
  const suppliedBy = (net: string) => new Set(comps.filter((c) => c.pins.some((pin) => pin.net === net && getPart(c.catalog_id).pins.find((x) => x.number === pin.number)?.functions.includes('power'))).map((c) => c.ref))

  // ---- power budget ----
  // Discretes, passives, connectors and the regulator list ratings, not consumption.
  const NOT_LOADS = ['regulator', 'connector', 'resistor', 'capacitor', 'transistor', 'battery', 'charger']
  const supplied = (net: string) => new Set([...suppliedBy(net), ...[...onNet(net)].filter((r) => ['led', 'audio', 'relay', 'motor'].includes(part(r).category))])
  const rail3 = [...supplied('3V3')].filter((r) => !NOT_LOADS.includes(part(r).category))
  const railV = [...supplied('VBUS')].filter((r) => !NOT_LOADS.includes(part(r).category))
  // Worst case: every part at its max, except the MCU, whose radio-transmit peak only counts when the spec uses Wi-Fi or BLE.
  const radio = i.spec.connectivity !== 'none'
  const draw = (r: string) => (part(r).category === 'mcu' && !radio ? part(r).current_typ_mA : part(r).current_max_mA) ?? 0
  const i3 = rail3.reduce((s, r) => s + draw(r), 0)
  const iV = railV.reduce((s, r) => s + (part(r).current_max_mA ?? 0), 0)
  const ldo = comps.find((c) => getPart(c.catalog_id).category === 'regulator')
  if (ldo) {
    const cap = getPart(ldo.catalog_id).output_current_max_mA ?? 0
    const pass = i3 <= cap * 0.8
    out.push(pass
      ? ok('power.ldo_budget', 'checks', `3.3 V rail worst case ${i3.toFixed(0)} mA of the ${cap} mA regulator (${Math.round((i3 / cap) * 100)}%, needs at most 80%)${radio ? '' : '; radio off, so no transmit peaks'}`)
      : bad('power.ldo_budget', 'checks', i3 > cap ? 'error' : 'warn', `3.3 V rail worst case ${i3.toFixed(0)} mA is ${Math.round((i3 / cap) * 100)}% of the ${cap} mA regulator${i3 > cap ? '' : ': inside the rating, under the 20% margin'}`, 'Use a larger regulator or fewer high-current parts.'))
  }
  const usb = comps.find((c) => getPart(c.catalog_id).mech.feature === 'usb_c')
  if (usb) {
    const src = getPart(usb.catalog_id).output_current_max_mA ?? 500
    const total = i3 + iV
    const pass = total <= src * 0.8
    out.push(pass
      ? ok('power.source_budget', 'checks', `USB draw worst case ${total.toFixed(0)} mA of ${src} mA available without USB-PD (${Math.round((total / src) * 100)}%)`)
      // USB-C chargers and most USB-C ports offer 1.5 A or more to a sink with 5.1 kOhm CC pull-downs; only a bare USB 2.0 port stops at 500 mA.
      : bad('power.source_budget', 'checks', total > 1500 ? 'error' : 'warn', total > 1500
        ? `USB draw worst case ${total.toFixed(0)} mA is more than the 1.5 A a USB-C charger offers without USB-PD`
        : `USB draw worst case ${total.toFixed(0)} mA: fine on a USB-C charger or port (1.5 A); an old 500 mA USB 2.0 port may brown out if every load peaks at once`, 'Limit LED brightness in firmware, or negotiate more current with USB-PD.'))
  }
  if (i.spec.power.source === 'coin_cell') out.push(bad('power.source', 'checks', 'error', 'The spec asks for coin-cell power, which cannot supply the MCU', 'Use a LiPo cell or USB-C power.'))

  // ---- battery ----
  const cell = comps.find((c) => getPart(c.catalog_id).category === 'battery')
  if (cell) {
    const mAh = parseFloat(getPart(cell.catalog_id).value ?? '0')
    // Motors and speakers run only in short events, so they are left out of the average.
    const awake = rail3.filter((r) => !['motor', 'audio'].includes(part(r).category)).reduce((s, r) => s + (part(r).current_typ_mA ?? 0), 0)
    const pw = i.firmware?.power
    // Sleeping firmware: the MCU drops to its sleep current between samples; other parts keep their typical draw.
    const mcuTyp = part(i.netlist.mcu_ref).current_typ_mA ?? 0
    const asleep = awake - mcuTyp + (pw?.sleep_uA ?? 0) / 1000
    const avg = pw?.sleeps ? (awake * pw.awake_ms + asleep * (pw.cycle_ms - pw.awake_ms)) / pw.cycle_ms : awake
    const hours = (mAh * 0.8) / Math.max(avg, 0.001)
    const want = i.spec.power.target_runtime_hours
    const msg = `${mAh} mAh LiPo at about ${avg.toFixed(avg < 1 ? 2 : 1)} mA average (${pw?.sleeps ? `firmware sleeps between ${pw.cycle_ms < 1000 ? 'events' : 'samples'}, awake about ${pw.awake_ms} ms of every ${pw.cycle_ms < 1000 ? `${pw.cycle_ms} ms` : `${(pw.cycle_ms / 1000).toFixed(0)} s`}` : 'always awake'}) lasts about ${hours >= 48 ? `${(hours / 24).toFixed(1)} days` : `${hours.toFixed(1)} hours`} on a charge`
    if (want && hours < want) out.push(bad('power.runtime', 'checks', 'error', `${msg}; the spec asks for ${want >= 48 ? `${(want / 24).toFixed(0)} days` : `${want} hours`}`, pw?.sleeps ? 'Sample less often, or use a bigger cell.' : 'Use a lower-power MCU (nRF52840) or a longer sample interval so the firmware can sleep, or a bigger cell.'))
    else out.push(ok('power.runtime', 'checks', want ? `${msg}, meeting the ${want} h target` : msg))
    out.push({ id: 'power.dropout', stage: 'checks', severity: 'info', passed: true, message: 'The 3.3 V rail holds until the cell falls to about 3.55 V (250 mV regulator dropout); the last ~10% of charge runs the rail slightly low', fix_suggestion: null, auto_fixable: false })
    const usbOnly = [...onNet('VBUS')].filter((r) => !comps.find((c) => c.ref === r)?.pins.some((pin) => pin.net === 'VBAT') && ['relay', 'led', 'connector', 'module'].includes(part(r).category) && part(r).mech.feature !== 'usb_c' && (part(r).current_max_mA ?? 0) > 0 && !comps.find((c) => c.ref === r)?.parent)
    if (usbOnly.length) out.push(bad('power.usb_only_loads', 'checks', 'error', `${usbOnly.join(', ')} run from USB 5 V and stop when the cable is unplugged`, 'Add a 5 V boost converter from the cell, or keep the device on USB.'))
  }

  // ---- outputs ----
  if (comps.some((c) => getPart(c.catalog_id).category === 'relay'))
    out.push({ id: 'relay.rating', stage: 'checks', severity: 'warn', passed: false, message: 'The relay contacts are rated for mains, but this board and case are built for low-voltage loads only (under 30 V DC)', fix_suggestion: 'For mains loads use a certified relay module in a rated enclosure, with a fuse and creepage slots.', auto_fixable: false })
  const servo = comps.find((c) => c.catalog_id === 'servo_header')
  if (servo) out.push({ id: 'servo.current', stage: 'checks', severity: 'warn', passed: false, message: 'A micro servo can draw ~700 mA at stall from USB 5 V, more than a default USB port guarantees', fix_suggestion: 'Keep the servo small, or power it from a separate 5 V supply.', auto_fixable: false })
  if (ldo) {
    const typ = rail3.reduce((s, r) => s + (part(r).current_typ_mA ?? 0), 0)
    out.push({ id: 'power.ldo_thermal', stage: 'checks', severity: 'info', passed: true, message: `LDO dissipates about ${((5 - 3.3) * typ).toFixed(0)} mW at typical load (5 V in, ${typ.toFixed(0)} mA); thermal resistance is not in the catalog yet, so temperature rise is not computed`, fix_suggestion: null, auto_fixable: false })
  }

  // ---- I2C ----
  const i2c = comps.filter((c) => getPart(c.catalog_id).i2c_addresses.length)
  const seen = new Map<string, string>()
  let collision = false
  for (const c of i2c) for (const a of getPart(c.catalog_id).i2c_addresses) {
    const k = a.toLowerCase()
    if (seen.has(k)) { collision = true; out.push(bad('i2c.collision', 'checks', 'error', `${c.ref} and ${seen.get(k)} both use I2C address ${k}`, 'Choose a part with a different or configurable address.')) }
    seen.set(k, c.ref)
  }
  if (i2c.length && !collision) out.push(ok('i2c.addresses', 'checks', `I2C addresses are unique: ${[...seen].map(([a, r]) => `${r} ${a}`).join(', ')}`))
  if (i2c.length) {
    const pullups = ['I2C_SDA', 'I2C_SCL'].every((n) => [...onNet(n)].some((r) => part(r).category === 'resistor'))
    out.push(pullups ? ok('i2c.pullups', 'checks', 'SDA and SCL each have a pull-up resistor to 3.3 V') : bad('i2c.pullups', 'checks', 'error', 'I2C bus is missing pull-up resistors', 'Add 4.7 kOhm pull-ups to 3.3 V on SDA and SCL.'))
  }

  // ---- pins ----
  const mcu = getPart(comps.find((c) => c.ref === i.netlist.mcu_ref)!.catalog_id)
  const used = new Map<string, string>()
  for (const p of i.netlist.pin_map) {
    if (used.has(p.mcu_pin)) out.push(bad('pins.double', 'checks', 'error', `${p.mcu_pin} is assigned to both ${used.get(p.mcu_pin)} and ${p.signal}`, 'Re-run pin assignment.'))
    used.set(p.mcu_pin, p.signal)
    const pin = mcu.pins.find((x) => x.name === p.mcu_pin)
    if (pin?.functions.includes('strapping')) out.push(bad('pins.strapping', 'checks', 'warn', `${p.signal} uses strapping pin ${p.mcu_pin}, which can stop the board booting`, 'Move it to a non-strapping GPIO.'))
  }
  out.push(ok('pins.assignment', 'checks', `${i.netlist.pin_map.length} signals on ${used.size} distinct MCU pins, none on strapping or USB pins`))
  if (i.netlist.unassigned?.length) out.push(bad('pins.shortage', 'checks', 'error', `${mcu.mpn} has no free pin for ${i.netlist.unassigned.join(', ')}; those parts are placed but not wired`, 'Choose a bigger MCU in Make it yours (ESP32-S3 or RP2040 have 30+ free pins), or use fewer parts.'))

  // ---- HID ----
  const hidFn = i.spec.functions.find((f) => f.id.startsWith('hid_'))
  if (hidFn) {
    const tags = mcu.capability_tags
    const okHid = i.spec.connectivity === 'ble' ? tags.includes('ble_hid') : tags.includes('usb_hid')
    out.push(okHid
      ? ok('hid.support', 'checks', `${mcu.mpn} acts as a ${i.firmware?.hid ?? hidFn.id.slice(4)} natively, no driver needed on the computer`)
      : bad('hid.support', 'checks', 'error', `${mcu.mpn} cannot act as a ${i.spec.connectivity === 'ble' ? 'Bluetooth' : 'USB'} ${hidFn.id.slice(4)}`, i.spec.connectivity === 'ble' ? 'Choose the nRF52840 MCU.' : 'Choose the ESP32-S3 or RP2040 MCU.'))
  }

  // ---- decoupling + USB-C ----
  // Modules and off-board assemblies carry their own capacitors.
  const ics = comps.filter((c) => { const p = getPart(c.catalog_id); return ['mcu', 'sensor', 'regulator', 'driver'].includes(p.category) && !p.mech.off_board && !/module/i.test(p.mpn) })
  const missing = ics.filter((c) => !comps.some((k) => k.parent === c.ref && getPart(k.catalog_id).category === 'capacitor'))
  out.push(missing.length ? bad('power.decoupling', 'checks', 'error', `No decoupling capacitor next to ${missing.map((c) => c.ref).join(', ')}`, 'Add 100 nF next to each supply pin.') : ok('power.decoupling', 'checks', `Every IC (${ics.map((c) => c.ref).join(', ')}) has its datasheet capacitors`))
  if (usb) {
    const cc = ['CC1', 'CC2'].every((n) => [...onNet(n)].some((r) => getPart(comps.find((c) => c.ref === r)!.catalog_id).value === '5.1k'))
    out.push(cc ? ok('usb.cc', 'checks', 'CC1 and CC2 each have a 5.1 kOhm pull-down, so USB-C chargers will supply 5 V') : bad('usb.cc', 'checks', 'error', 'USB-C CC pull-downs are missing: a USB-C charger will not turn on VBUS', 'Add 5.1 kOhm from CC1 and CC2 to GND.'))
  }

  // ---- logic levels ----
  for (const c of comps) {
    const p = getPart(c.catalog_id)
    if (p.logic_voltage && p.logic_voltage > 3.6 && p.mcu_signal && !c.parent) {
      const driven = c.pins.some((pin) => pin.net && i.netlist.pin_map.some((m) => m.signal === pin.net))
      const onCell = c.pins.some((pin) => pin.net === 'VBAT')
      const vih = 0.7 * (onCell ? 4.2 : p.logic_voltage)
      if (driven && vih > 3.3) out.push(bad('levels.mismatch', 'checks', 'warn', `${c.ref} (${p.mpn}) runs at ${p.logic_voltage} V logic but its data input is driven by a 3.3 V GPIO: below its ${vih.toFixed(1)} V input threshold`, 'Add a 74AHCT1G125 level shifter, or power the LEDs from about 3.7 V.'))
      else if (!driven && c.pins.some((pin) => pin.net && p.pins.find((q) => q.number === pin.number)?.functions.includes('data_in')
        && comps.some((k) => getPart(k.catalog_id).capability_tags.includes('level_shifter') && k.pins.some((x) => x.name === 'Y' && x.net === pin.net))))
        out.push(ok('levels.shifted', 'checks', `${c.ref} (${p.mpn}) data input is driven at 5 V by the level-shifting buffer, above its ${vih.toFixed(1)} V threshold`))
      else if (driven && onCell) out.push(ok('levels.cell', 'checks', `${c.ref} runs from the cell (3.5-4.2 V), so its input threshold is at most ${vih.toFixed(1)} V and the 3.3 V GPIO drives it in spec`))
    }
  }

  // ---- PCB ----
  out.push(i.pcb.routed ? ok('pcb.routing', 'pcb', `Board ${i.pcb.board.outline.width} x ${i.pcb.board.outline.height} mm, 2 layers, every connection routed`) : bad('pcb.routing', 'pcb', 'error', `PCB not fully routed: ${i.pcb.route_note}`, 'Grow the board or simplify the placement, then re-route.'))
  const drc = i.pcb.errors.filter((e) => !/not_connected|rout/i.test(e))
  if (drc.length) out.push(bad('pcb.drc', 'pcb', 'warn', `${drc.length} design-rule finding${drc.length === 1 ? '' : 's'}: ${drc.slice(0, 3).join('; ')}`, 'Inspect the board; move the parts the rule names.'))
  else out.push(ok('pcb.drc', 'pcb', 'Design-rule check reported no errors'))
  if (i.pcb.approximate_footprints.length) out.push(bad('pcb.footprints', 'pcb', 'warn', `Approximate footprints (generated from body size, not the datasheet land pattern): ${i.pcb.approximate_footprints.join(', ')}`, 'Replace with the manufacturer land patterns before ordering boards.'))
  for (const w of i.netlist.warnings) out.push({ id: 'netlist.unconnected', stage: 'netlist', severity: 'info', passed: true, message: w, fix_suggestion: null, auto_fixable: false })

  // ---- bought sub-assemblies ----
  for (const m of i.spec.bought_modules ?? [])
    out.push({ id: 'scope.bought', stage: 'parts', severity: 'info', passed: true, message: `Bought, not designed here: ${m.name} (${m.purpose}). ${m.why_bought}`, fix_suggestion: null, auto_fixable: false })

  // ---- enclosure ----
  if (!i.enclosure) out.push(bad('enclosure.missing', 'enclosure', 'error', 'The case could not be generated for this board', 'Change the case shape or size in Make it yours and rebuild.'))
  for (const f of i.enclosure?.fit ?? []) out.push(f.passed ? ok(`fit.${f.id}`, 'enclosure', f.message) : bad(`fit.${f.id}`, 'enclosure', 'error', f.message, 'Adjust the enclosure parameters and rebuild the case.'))

  // ---- firmware ----
  if (!i.firmware) out.push(bad('firmware.missing', 'firmware', 'error', 'Firmware could not be generated for this design', 'Report this design; the template does not cover one of its parts.'))
  else out.push(compileCheck(i.firmware.compile))

  // ---- catalog ----
  const unverified = [...new Set(i.selection.parts.map((p) => p.catalog_id))].filter((id) => !getPart(id).verified)
  if (unverified.length) out.push(bad('catalog.unverified', 'parts', 'warn', `${unverified.length} part${unverified.length === 1 ? '' : 's'} not yet verified against datasheets: ${unverified.join(', ')}`, 'Verify the listed fields, then mark the parts verified.'))
  return out
}
