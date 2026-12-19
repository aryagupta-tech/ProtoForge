/**
 * Deterministic placement. Groups = a main part plus its support passives.
 * Three layouts, picked from what is on the board:
 *  - keyboard: switches on the 19.05 mm key grid in the real layout, each key's LED in its
 *    switch's LED window and its matrix diode in the gap beside it; the controller in a strip
 *    behind the keys with USB-C in the back edge.
 *  - mouse: x runs front (cable) to back. Left and right clicks under the front of the shell,
 *    the wheel between them with the middle click beside it, thumb buttons on the left edge,
 *    the sensor's cable header mid-board, the controller packed behind.
 *  - anything else: USB-C on the left edge, the MCU on the right edge (antenna at the edge),
 *    the rest shelf-packed in between.
 * Origin: board bottom-left, mm.
 */
import { getPart } from '@/lib/catalog'
import { keyLayout, U } from '@/lib/device/keyboard'
import type { Netlist, NetlistComponent, Part } from '@/lib/schemas'

export const BUILTIN_FOOTPRINTS: Record<string, number> = { '0603': 2, sot23: 3, sot23_5: 5, sod123: 2, pinrow3: 3, pinrow4: 4, pinrow5: 5, pinrow7: 7, soic8: 8, msop8: 8, tssop16: 16 }
/** The generated 1.5 mm DFN4 has overlapping pads. Use the worker's spaced
 * approximation and mark it for datasheet review until a verified layout is available. */
export const REAL_FOOTPRINT = /^(qfn\d+_|dfn(?!4_w1\.5_)\d+_w|jst_ph_\d|crystal$|tssop\d+$|msop\d+$|soic\d+$|pinrow\d+$|sot223$)/
/** Land patterns the worker draws itself from the datasheet (not approximations). */
export const DRAWN_FOOTPRINTS = new Set(['custom:mx_switch', 'custom:usb_c_16p_hro'])
export const MARGIN = 6 // keeps parts clear of the M3 holes in the corners
export const HOLE_INSET = 3.5
export const GAP = 2

export type Role = 'key' | 'key_led' | 'click' | 'middle' | 'wheel' | 'side' | 'top_button' | null

export interface Placed {
  ref: string
  catalog_id: string
  x: number // centre, mm from board left
  y: number // centre, mm from board bottom
  rotation: number
  w: number // footprint extent along x
  h: number // along y
  height: number // mm above the board top surface
  feature: Part['mech']['feature']
  edge: 'left' | 'right' | 'top' | 'bottom' | null
  builtin: boolean
  /** What the part does in a keyboard or mouse layout (drives the case). */
  role?: Role
  /** Support parts never get a case opening (an RP2040's BOOTSEL button stays inside). */
  parent?: string | null
  /** Keyboard keys: width in u and the key's legend. */
  key?: { w: number; label: string }
}

export interface Placement {
  width: number; height: number; parts: Placed[]; holes: { x: number; y: number; d: number }[]
  layout?: 'keyboard' | 'mouse' | 'generic'
  /** Keyboard: the layout name and the key area (board mm). */
  keyboard?: { name: string; x0: number; y0: number; w: number; h: number }
}

function extent(part: Part, rotated = false) {
  const passive = part.category === 'resistor' || part.category === 'capacitor'
  const pad = passive ? 1.0 : 1.4
  const w = part.dimensions_mm.l + pad
  const h = part.dimensions_mm.w + pad
  return rotated ? { w: h, h: w } : { w, h }
}

const isBuiltin = (p: Part) => BUILTIN_FOOTPRINTS[p.footprint] === p.pins.length || REAL_FOOTPRINT.test(p.footprint) || DRAWN_FOOTPRINTS.has(p.footprint)

interface Group { refs: string[]; w: number; h: number; layout: { ref: string; dx: number; dy: number; w: number; h: number }[]; edge: 'left' | 'right' | null }

/** A main part on top, its support passives in rows beneath it. */
function groupsOf(mains: NetlistComponent[], parts: Map<string, Part>, children: Map<string, string[]>): Group[] {
  return mains.map((m) => {
    const mp = parts.get(m.ref)!
    const me = extent(mp)
    const kids = (children.get(m.ref) ?? []).map((r) => ({ ref: r, ...extent(parts.get(r)!) }))
    // Support parts in rows beneath the main part, wrapped so a chip with many passives stays compact.
    const maxRow = Math.max(me.w, 18)
    const kidRows: (typeof kids)[] = []
    for (const k of kids) {
      const row = kidRows.at(-1)
      if (row && row.reduce((s, x) => s + x.w + 0.8, 0) + k.w <= maxRow) row.push(k)
      else kidRows.push([k])
    }
    const rowWs = kidRows.map((r) => r.reduce((s, k) => s + k.w + 0.8, -0.8))
    const rowHs = kidRows.map((r) => Math.max(...r.map((k) => k.h)))
    const w = Math.max(me.w, ...rowWs, 0)
    const kidsH = rowHs.reduce((s, h) => s + h + 1.0, 0) + (kids.length ? 0.2 : 0)
    const layout = [{ ref: m.ref, dx: (w - me.w) / 2, dy: kidsH, w: me.w, h: me.h }]
    let y = 0
    kidRows.forEach((row, ri) => {
      let x = (w - rowWs[ri]) / 2
      for (const k of row) { layout.push({ ref: k.ref, dx: x, dy: y, w: k.w, h: k.h }); x += k.w + 0.8 }
      y += rowHs[ri] + 1.0
    })
    const cable = [m.ref, ...kids.map((k) => k.ref)].some((r) => ['cable', 'card'].includes(parts.get(r)!.mech.feature ?? ''))
    const edge = mp.mech.feature === 'usb_c' || cable ? 'left' : mp.category === 'mcu' ? 'right' : null
    return { refs: [m.ref, ...kids.map((k) => k.ref)], w, h: me.h + kidsH, layout, edge }
  })
}

/** Shelf-pack groups into rows no wider than `target`; offsets from the packed area's bottom-left. */
function shelf(groups: Group[], target: number) {
  const rows: { groups: Group[]; w: number; h: number }[] = []
  for (const g of [...groups].sort((a, b) => b.h - a.h)) {
    const row = rows.find((r) => r.w + g.w + GAP <= target)
    if (row) { row.groups.push(g); row.w += g.w + GAP; row.h = Math.max(row.h, g.h) }
    else rows.push({ groups: [g], w: g.w, h: g.h })
  }
  const w = Math.max(0, ...rows.map((r) => r.w))
  const h = rows.reduce((s, r) => s + r.h + GAP, 0) - (rows.length ? GAP : 0)
  const at: { g: Group; x: number; y: number }[] = []
  let y = 0
  for (const r of rows.slice().reverse()) {
    let x = (w - r.w) / 2
    for (const g of r.groups) { at.push({ g, x, y: y + (r.h - g.h) }); x += g.w + GAP }
    y += r.h + GAP
  }
  return { w, h, at }
}

/** Reserve a row for the visible instruments so an OLED and its grille, or
 * a rangefinder and buzzer, sit side by side. Keep support parts with their owner. */
function instrumentRow(groups: Group[], parts: Map<string, Part>, target: number) {
  const main = (g: Group) => parts.get(g.refs[0])!
  const screen = groups.find(g => main(g).mech.feature === 'display_window')
  const sensor = groups.find(g => main(g).capability_tags.includes('sense_distance'))
  const sound = groups.find(g => main(g).mech.feature === 'buzzer')
  const vents = groups.filter(g => main(g).mech.feature === 'vent')
  const row = screen && vents.length && vents.length <= 2 ? [screen, ...vents]
    : sensor && sound ? [sensor, sound] : []
  if (!row.length) return shelf(groups, target)
  const cells = row.map(g => ({ g, width: Math.max(g.w + 4, screen ? 16 : 23) }))
  const width = cells.reduce((n, cell) => n + cell.width, 0)
  const rest = shelf(groups.filter(g => !row.includes(g)), Math.max(width, target))
  const w = Math.max(width, rest.w)
  const at = rest.at.map(item => ({ ...item, x: item.x + (w - rest.w) / 2 }))
  const centerY = rest.h + (rest.h ? GAP : 0) + Math.max(...row.map(g => g.layout[0].dy + g.layout[0].h / 2))
  let x = (w - width) / 2
  for (const cell of cells) {
    const g = cell.g
    at.push({ g, x: x + (cell.width - g.w) / 2, y: centerY - g.layout[0].dy - g.layout[0].h / 2 })
    x += cell.width
  }
  return { at, w, h: centerY + Math.max(...row.map(g => g.layout[0].h / 2)) }
}

/** Pack into a band of fixed height: widen the shelves until the stack fits. */
function shelfInHeight(groups: Group[], maxH: number) {
  const minW = Math.max(0, ...groups.map((g) => g.w))
  for (let t = minW; t < 2000; t += 2) {
    const s = shelf(groups, t)
    if (s.h <= maxH) return s
  }
  return shelf(groups, 2000)
}

const cornerHoles = (width: number, height: number) => [
  { x: HOLE_INSET, y: HOLE_INSET }, { x: width - HOLE_INSET, y: HOLE_INSET },
  { x: HOLE_INSET, y: height - HOLE_INSET }, { x: width - HOLE_INSET, y: height - HOLE_INSET },
].map((h) => ({ ...h, d: 3.2 }))

function childrenOf(comps: NetlistComponent[], parts: Map<string, Part>) {
  const ch = new Map<string, string[]>()
  for (const c of comps) if (c.parent && parts.has(c.parent)) ch.set(c.parent, [...(ch.get(c.parent) ?? []), c.ref])
  return ch
}

function placer(comps: NetlistComponent[], parts: Map<string, Part>) {
  const list: Placed[] = []
  const put1 = (ref: string, x: number, y: number, extra: Partial<Placed> = {}) => {
    const c = comps.find((q) => q.ref === ref)!
    const p = parts.get(ref)!
    const e = extent(p, extra.rotation === 90 || extra.rotation === 270)
    list.push({ ref, catalog_id: c.catalog_id, x, y, rotation: 0, w: e.w, h: e.h, height: p.mech.mount_height_mm, feature: p.mech.feature, edge: null, builtin: isBuiltin(p), role: null, parent: c.parent, ...extra })
  }
  const putGroup = (g: Group, ox: number, oy: number, edge: Placed['edge']) => {
    for (const l of g.layout) put1(l.ref, ox + l.dx + l.w / 2, oy + l.dy + l.h / 2, { edge: l.ref === g.refs[0] ? edge : null })
  }
  return { list, put1, putGroup }
}

export function place(net: Netlist): Placement {
  // Off-board parts (a battery under the board) are not placed on the PCB.
  const comps = net.components.filter((c) => !getPart(c.catalog_id).mech.off_board)
  const parts = new Map(comps.map((c) => [c.ref, getPart(c.catalog_id)]))
  const tag = (c: NetlistComponent, t: string) => parts.get(c.ref)!.capability_tags.includes(t)
  const keys = comps.filter((c) => !c.parent && tag(c, 'key_switch'))
  const pl = keys.length >= 4 ? placeKeyboard(comps, parts, keys) : comps.some((c) => tag(c, 'mouse_click')) ? placeMouse(comps, parts) : placeGeneric(comps, parts)
  // USB-C: the receptacle's front sits flush with the board edge, so a plug seats fully.
  for (const p of pl.parts) {
    if (p.feature !== 'usb_c') continue
    const half = parts.get(p.ref)!.dimensions_mm.l / 2
    if (p.edge === 'left') p.x = half
    else if (p.edge === 'top') p.y = pl.height - half
  }
  return pl
}

function placeGeneric(comps: NetlistComponent[], parts: Map<string, Part>): Placement {
  const ch = childrenOf(comps, parts)
  const childSet = new Set([...ch.values()].flat())
  const groups = groupsOf(comps.filter((c) => !childSet.has(c.ref)), parts, ch)
  const left = groups.filter((g) => g.edge === 'left')
  const right = groups.filter((g) => g.edge === 'right')
  const middle = groups.filter((g) => !g.edge)

  const area = middle.reduce((s, g) => s + (g.w + GAP) * (g.h + GAP), 0)
  const target = Math.max(28, Math.sqrt(area) * 1.05, ...middle.map((g) => g.w))
  const mid = instrumentRow(middle, parts, target)
  const leftW = Math.max(0, ...left.map((g) => g.w))
  const rightW = Math.max(0, ...right.map((g) => g.w))
  // Edge groups stack along their edge, so a side needs the sum of its groups' heights.
  const stackH = (gs: Group[]) => gs.reduce((s, g) => s + g.h, 0) + Math.max(0, gs.length - 1) * GAP
  const innerH = Math.max(mid.h, stackH(left), stackH(right), 20)
  const width = Math.ceil(MARGIN + leftW + (leftW ? GAP * 2 : 0) + mid.w + (rightW ? GAP * 2 : 0) + rightW + MARGIN)
  const height = Math.ceil(innerH + 2 * MARGIN)

  const o = placer(comps, parts)
  // Left edge: connector body flush with the board edge (its centre sits half a body in).
  let y = (height - left.reduce((s, g) => s + g.h + GAP, -GAP)) / 2
  for (const g of left) { o.putGroup(g, 0.6, y, 'left'); y += g.h + GAP }
  y = (height - right.reduce((s, g) => s + g.h + GAP, -GAP)) / 2
  for (const g of right) { o.putGroup(g, width - g.w - 0.6, y, 'right'); y += g.h + GAP }
  const mx0 = MARGIN + leftW + (leftW ? GAP * 2 : 0)
  const my0 = MARGIN + (innerH - mid.h) / 2
  for (const a of mid.at) o.putGroup(a.g, mx0 + a.x, my0 + a.y, null)
  return { width, height, parts: o.list, holes: cornerHoles(width, height), layout: 'generic' }
}

function placeKeyboard(comps: NetlistComponent[], parts: Map<string, Part>, keys: NetlistComponent[]): Placement {
  const layout = keyLayout(keys.length)
  const ch = childrenOf(comps, parts)
  const leds = comps.filter((c) => !c.parent && parts.get(c.ref)!.capability_tags.includes('under_key'))
  const ledFor = new Map(leds.slice(0, keys.length).map((l, i) => [l.ref, keys[i].ref]))
  const done = new Set<string>([...keys.map((k) => k.ref), ...ledFor.keys()])
  for (const r of [...done]) for (const kid of ch.get(r) ?? []) done.add(kid)
  const childSet = new Set([...ch.values()].flat())

  // Everything else goes in the controller strip behind the keys.
  const restGroups = groupsOf(comps.filter((c) => !done.has(c.ref) && !childSet.has(c.ref)), parts, ch)
  const usb = restGroups.filter((g) => parts.get(g.refs[0])!.mech.feature === 'usb_c')
  const others = restGroups.filter((g) => !usb.includes(g))
  const side = 5
  const keysW = layout.width_u * U, keysH = layout.height_u * U
  const usbE = usb.map((g) => extent(parts.get(g.refs[0])!, true))
  const usbW = usbE.reduce((s, e) => s + e.w + GAP * 2, 0)
  const inset = HOLE_INSET + 4
  const width0 = Math.ceil(Math.max(keysW + 2 * side, 60))
  let strip = shelf(others, Math.max(28, ...others.map((g) => g.w), width0 - 2 * inset - usbW))
  const width = Math.ceil(Math.max(width0, strip.w + usbW + 2 * inset))
  strip = shelf(others, width - 2 * inset - usbW)
  const stripH = Math.max(strip.h, ...usbE.map((e) => e.h + 4), 13)
  const kx0 = (width - keysW) / 2, ky0 = side
  const keyTop = ky0 + keysH
  const height = Math.ceil(keyTop + GAP * 2 + stripH + 3)

  const o = placer(comps, parts)
  keys.forEach((k, i) => {
    const pos = layout.keys[i]
    const x = kx0 + pos.x * U, y = keyTop - pos.y * U
    o.put1(k.ref, x, y, { role: 'key', key: { w: pos.w, label: pos.label } })
    // Matrix diode in the gap beside the switch (left of it for the rightmost key of a row).
    const rowKeys = layout.keys.filter((q) => q.row === pos.row)
    const last = pos.x === Math.max(...rowKeys.map((q) => q.x))
    // That gap also holds the left neighbour's diode, so this one sits above it.
    for (const kid of ch.get(k.ref) ?? []) o.put1(kid, x + (last ? -1 : 1) * (pos.w * U) / 2, y + (last && rowKeys.length > 1 ? 4.8 : 0), { rotation: 90 })
  })
  for (const [ledRef, keyRef] of ledFor) {
    const kp = o.list.find((p) => p.ref === keyRef)!
    // The MX LED window is 5.08 mm south of the switch centre (the pins are north); its capacitor in the gap below.
    o.put1(ledRef, kp.x, kp.y - 5.08, { role: 'key_led' })
    ;(ch.get(ledRef) ?? []).forEach((kid, j) => o.put1(kid, kp.x - 4 + j * 3, kp.y - U / 2, {}))
  }
  // Strip: USB-C in the back edge at the left, rotated so the receptacle faces out; the rest beside it.
  const sy = keyTop + GAP * 2
  let ux = inset
  usb.forEach((g, gi) => {
    const e = usbE[gi]
    const cx = ux + e.w / 2
    o.put1(g.refs[0], cx, height - 0.6 - e.h / 2, { rotation: 270, edge: 'top' })
    g.refs.slice(1).forEach((kid, j) => o.put1(kid, cx - e.w / 2 + 1.5 + j * 3.2, height - 0.6 - e.h - 2, {}))
    ux += e.w + GAP * 2
  })
  for (const a of strip.at) o.putGroup(a.g, ux + a.x, sy + a.y, null)
  return {
    width, height, parts: o.list, holes: cornerHoles(width, height), layout: 'keyboard',
    keyboard: { name: layout.name, x0: kx0, y0: ky0, w: keysW, h: keysH },
  }
}

function placeMouse(comps: NetlistComponent[], parts: Map<string, Part>): Placement {
  const ch = childrenOf(comps, parts)
  const childSet = new Set([...ch.values()].flat())
  const mains = comps.filter((c) => !childSet.has(c.ref))
  const has = (c: NetlistComponent, t: string) => parts.get(c.ref)!.capability_tags.includes(t)
  const clicks = mains.filter((c) => has(c, 'mouse_click')).slice(0, 3)
  const wheel = mains.find((c) => parts.get(c.ref)!.mech.feature === 'wheel')
  const sides = mains.filter((c) => has(c, 'side_button')).slice(0, 2)
  const header = mains.find((c) => c.catalog_id === 'header_7p')
  const tops = mains.filter((c) => parts.get(c.ref)!.mech.feature === 'button' && !clicks.includes(c) && !sides.includes(c) && !has(c, 'mouse_click')).slice(0, 2)
  const fixed = [...clicks, wheel, ...sides, ...tops, header].filter((c): c is NetlistComponent => !!c)
  const fixedSet = new Set(fixed.map((c) => c.ref))
  const groups = groupsOf(mains.filter((c) => !fixedSet.has(c.ref)), parts, ch)
  const usb = groups.filter((g) => g.edge === 'left')
  const rest = groups.filter((g) => !usb.includes(g)).map((g) => ({ ...g, edge: null }))

  // 40 mm wide so the board's front corners fit inside the narrow nose of the shell.
  const W = 40, c = W / 2
  const rearX = 63
  const packed = shelfInHeight(rest, W - 2 * MARGIN)
  const L = Math.ceil(Math.max(84, rearX + packed.w + MARGIN))
  const o = placer(comps, parts)
  for (const g of usb) o.putGroup(g, 0.6, c - g.h / 2, 'left')
  // Left (low y = the hand's left) and right clicks under the front of the shell; the middle click beside the wheel.
  if (clicks[0]) o.put1(clicks[0].ref, 13, c - 11, { role: 'click' })
  if (clicks[1]) o.put1(clicks[1].ref, 13, c + 11, { role: 'click' })
  if (clicks[2]) o.put1(clicks[2].ref, 27, c - 9, { role: 'middle' })
  if (wheel) o.put1(wheel.ref, 27, c + 9, { role: 'wheel' })
  // Thumb buttons on the left edge, plungers out over the edge.
  sides.forEach((s, i) => o.put1(s.ref, 44 + i * 12, 0.6 + extent(parts.get(s.ref)!).h / 2, { role: 'side', edge: 'bottom' }))
  // Extra buttons (DPI) on top, behind the wheel.
  tops.forEach((b, i) => o.put1(b.ref, 48, c + (tops.length > 1 ? (i ? -4 : 4) : 0), { role: 'top_button' }))
  if (header) o.put1(header.ref, 52, c - 11)
  // Support parts of the fixed parts (rare): a row beside the header.
  let n = 0
  for (const f of fixed) for (const kid of ch.get(f.ref) ?? []) { o.put1(kid, 44 + (n % 5) * 3.6, c + 11 + Math.floor(n / 5) * 3, {}); n++ }
  const y0 = MARGIN + (W - 2 * MARGIN - packed.h) / 2
  for (const a of packed.at) o.putGroup(a.g, rearX + a.x, y0 + a.y, null)
  return { width: L, height: W, parts: o.list, holes: cornerHoles(L, W), layout: 'mouse' }
}
