/**
 * Deterministic placement. Groups = a main part plus its support passives.
 * USB-C goes on the left edge, the MCU on the right edge (antenna at the board edge),
 * everything else is shelf-packed in between. Origin: board bottom-left, mm.
 */
import { getPart } from '@/lib/catalog'
import type { Netlist, Part } from '@/lib/schemas'

export const BUILTIN_FOOTPRINTS: Record<string, number> = { '0603': 2, sot23: 3, sot23_5: 5, sod123: 2, pinrow3: 3, pinrow4: 4, pinrow5: 5, pinrow7: 7, dfn4: 4, soic8: 8, msop8: 8, tssop16: 16 }
/** Footprint-generator strings with datasheet land patterns (wired by pad number in the worker). */
export const REAL_FOOTPRINT = /^(qfn\d+_|dfn\d+_w|jst_ph_\d|crystal$|tssop\d+$|msop\d+$|soic\d+$|pinrow\d+$)/
export const MARGIN = 6 // keeps parts clear of the M3 holes in the corners
export const HOLE_INSET = 3.5
export const GAP = 2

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
  edge: 'left' | 'right' | null
  builtin: boolean
}

export interface Placement { width: number; height: number; parts: Placed[]; holes: { x: number; y: number; d: number }[] }

function extent(part: Part, rotated = false) {
  const passive = part.category === 'resistor' || part.category === 'capacitor'
  const pad = passive ? 1.0 : 1.4
  const w = part.dimensions_mm.l + pad
  const h = part.dimensions_mm.w + pad
  return rotated ? { w: h, h: w } : { w, h }
}

export function place(net: Netlist): Placement {
  // Off-board parts (a battery under the board) are not placed on the PCB.
  const comps = net.components.filter((c) => !getPart(c.catalog_id).mech.off_board)
  const parts = new Map(comps.map((c) => [c.ref, getPart(c.catalog_id)]))
  const children = new Map<string, string[]>()
  for (const c of comps) if (c.parent && parts.has(c.parent)) children.set(c.parent, [...(children.get(c.parent) ?? []), c.ref])
  const childSet = new Set([...children.values()].flat())
  const mains = comps.filter((c) => !childSet.has(c.ref))

  // A group: main part on top, its passives in a row beneath it.
  interface Group { refs: string[]; w: number; h: number; layout: { ref: string; dx: number; dy: number; w: number; h: number }[]; edge: 'left' | 'right' | null }
  const groups: Group[] = mains.map((m) => {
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

  const left = groups.filter((g) => g.edge === 'left')
  const right = groups.filter((g) => g.edge === 'right')
  const middle = groups.filter((g) => !g.edge).sort((a, b) => b.h - a.h)

  // Middle: shelf-pack into rows no wider than a target width.
  const area = middle.reduce((s, g) => s + (g.w + GAP) * (g.h + GAP), 0)
  const target = Math.max(28, Math.sqrt(area) * 1.05, ...middle.map((g) => g.w))
  const rows: { groups: Group[]; w: number; h: number }[] = []
  for (const g of middle) {
    const row = rows.find((r) => r.w + g.w + GAP <= target)
    if (row) { row.groups.push(g); row.w += g.w + GAP; row.h = Math.max(row.h, g.h) }
    else rows.push({ groups: [g], w: g.w, h: g.h })
  }
  const midW = Math.max(0, ...rows.map((r) => r.w))
  const midH = rows.reduce((s, r) => s + r.h + GAP, 0) - (rows.length ? GAP : 0)
  const leftW = Math.max(0, ...left.map((g) => g.w))
  const rightW = Math.max(0, ...right.map((g) => g.w))
  // Edge groups stack along their edge, so a side needs the sum of its groups' heights.
  const stackH = (gs: Group[]) => gs.reduce((s, g) => s + g.h, 0) + Math.max(0, gs.length - 1) * GAP
  const sideH = Math.max(stackH(left), stackH(right))

  const innerH = Math.max(midH, sideH, 20)
  const width = Math.ceil(MARGIN + leftW + (leftW ? GAP * 2 : 0) + midW + (rightW ? GAP * 2 : 0) + rightW + MARGIN)
  const height = Math.ceil(innerH + 2 * MARGIN)

  const out: Placed[] = []
  const put = (g: Group, ox: number, oy: number, edge: Placed['edge']) => {
    for (const l of g.layout) {
      const c = comps.find((x) => x.ref === l.ref)!
      const p = parts.get(l.ref)!
      out.push({
        ref: l.ref, catalog_id: c.catalog_id, x: ox + l.dx + l.w / 2, y: oy + l.dy + l.h / 2, rotation: 0,
        w: l.w, h: l.h, height: p.mech.mount_height_mm, feature: p.mech.feature,
        edge: l.ref === g.refs[0] ? edge : null,
        builtin: BUILTIN_FOOTPRINTS[p.footprint] === p.pins.length || REAL_FOOTPRINT.test(p.footprint),
      })
    }
  }
  // Left edge: connector body flush with the board edge (its centre sits half a body in).
  let y = (height - left.reduce((s, g) => s + g.h + GAP, -GAP)) / 2
  for (const g of left) { put(g, 0.6, y, 'left'); y += g.h + GAP }
  y = (height - right.reduce((s, g) => s + g.h + GAP, -GAP)) / 2
  for (const g of right) { put(g, width - g.w - 0.6, y, 'right'); y += g.h + GAP }
  let ry = MARGIN + (innerH - midH) / 2
  const mx0 = MARGIN + leftW + (leftW ? GAP * 2 : 0)
  for (const r of rows.slice().reverse()) {
    let x = mx0 + (midW - r.w) / 2
    for (const g of r.groups) { put(g, x, ry + (r.h - g.h), null); x += g.w + GAP }
    ry += r.h + GAP
  }
  const holes = [
    { x: HOLE_INSET, y: HOLE_INSET }, { x: width - HOLE_INSET, y: HOLE_INSET },
    { x: HOLE_INSET, y: height - HOLE_INSET }, { x: width - HOLE_INSET, y: height - HOLE_INSET },
  ].map((h) => ({ ...h, d: 3.2 }))
  return { width, height, parts: out, holes }
}
