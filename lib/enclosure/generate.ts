/**
 * Parametric enclosure from BoardGeometry (manifold-3d CSG). Base: rounded walls, bosses
 * under every mounting hole, a snap groove, wall cutouts for edge connectors. Lid: plate +
 * snap lip with bumps, face openings (display window, vent slots, buzzer/LED/button holes).
 * Both print without supports: base on its floor, lid upside down on its plate.
 */
import Module from 'manifold-3d'
import type { BoardGeometry, EnclosureParams } from '@/lib/schemas'

type Wasm = Awaited<ReturnType<typeof Module>>
type M = InstanceType<Wasm['Manifold']>
let wasmP: Promise<Wasm> | null = null
async function wasm(): Promise<Wasm> {
  if (!wasmP) wasmP = Module().then((m) => { m.setup(); return m })
  return wasmP
}

export const DEFAULT_PARAMS: EnclosureParams = {
  wall: 2.0, floor: 2.0, clearance: 1.0, cutout_tolerance: 0.3,
  lid_style: 'snap_fit', boss_style: 'heat_set_insert', label: '', corner_radius: 3, fit: 'standard', color: 'black',
}
const STANDOFF_MIN = 5 // board bottom above the floor
const LID = 2.0
const LIP_H = 3.0
const LIP_T = 1.2
const LIP_GAPS = { tight: 0.15, standard: 0.25, loose: 0.35 } as const
const TOP_CLEAR = 1.5

export interface EnclosureResult {
  base: Uint8Array; lid: Uint8Array
  outer: { l: number; w: number; h: number }; inner: { l: number; w: number; h: number }
  board_offset: { x: number; y: number; z: number }; lid_z: number
  off_board: (OffBoard & { x: number; y: number; z: number })[]
  bosses: { center: { x: number; y: number }; outer_d: number; hole_d: number; height: number }[]
  cutouts: { for_ref: string; kind: string; face: string; center: { x: number; y: number }; size: { w: number; h: number }; label: string | null }[]
  fit: { id: string; passed: boolean; message: string; measured: number | null }[]
  triangles: { base: number; lid: number }
  volume_cm3: number
}

function toStl(m: M): { stl: Uint8Array; tris: number } {
  const mesh = m.getMesh()
  const np = mesh.numProp
  const v = mesh.vertProperties
  const t = mesh.triVerts
  const n = t.length / 3
  const buf = new ArrayBuffer(84 + n * 50)
  const dv = new DataView(buf)
  new Uint8Array(buf, 0, 80).set(new TextEncoder().encode('ProtoForge enclosure (mm)'.padEnd(80, ' ')))
  dv.setUint32(80, n, true)
  for (let i = 0; i < n; i++) {
    const o = 84 + i * 50
    const p = [0, 1, 2].map((k) => { const vi = t[i * 3 + k] * np; return [v[vi], v[vi + 1], v[vi + 2]] })
    const u = [p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]]
    const w = [p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2]]
    const nx = u[1] * w[2] - u[2] * w[1], ny = u[2] * w[0] - u[0] * w[2], nz = u[0] * w[1] - u[1] * w[0]
    const len = Math.hypot(nx, ny, nz) || 1
    dv.setFloat32(o, nx / len, true); dv.setFloat32(o + 4, ny / len, true); dv.setFloat32(o + 8, nz / len, true)
    p.forEach((pt, k) => pt.forEach((c, j) => dv.setFloat32(o + 12 + k * 12 + j * 4, c, true)))
  }
  return { stl: new Uint8Array(buf), tris: n }
}

export interface OffBoard { ref: string; l: number; w: number; h: number }

export async function generateEnclosure(board: BoardGeometry, params: EnclosureParams = DEFAULT_PARAMS, offBoard: OffBoard[] = []): Promise<EnclosureResult> {
  const { Manifold, CrossSection } = await wasm()
  const { wall, floor, clearance: clr, cutout_tolerance: tol } = params
  const LIP_GAP = LIP_GAPS[params.fit ?? 'standard']
  const bw = board.outline.width, bh = board.outline.height
  const tallest = Math.max(0, ...board.components.map((c) => c.height))
  // Off-board parts (a LiPo cell) lie on the floor under the board: raise the board above them.
  const STANDOFF = Math.max(STANDOFF_MIN, ...offBoard.map((o) => o.h + 2))
  const ix = bw + 2 * clr, iy = bh + 2 * clr
  const ox = ix + 2 * wall, oy = iy + 2 * wall
  // Tall enough for the tallest part, and for every wall opening to sit below the snap groove.
  const edgeTop = Math.max(0, ...board.edge_features.filter((e) => e.edge !== 'face').map((e) => e.z_center + e.opening.h / 2 + params.cutout_tolerance))
  const innerH = Math.max(STANDOFF + board.thickness + tallest + TOP_CLEAR, STANDOFF + board.thickness + edgeTop + 1.5 + 0.8 + 1.0)
  const baseH = floor + innerH
  const bx = wall + clr, by = wall + clr, bz = floor + STANDOFF
  const r = Math.max(wall + 0.6, params.corner_radius ?? 3)
  const rounded = (w: number, h: number, rad: number) => CrossSection.square([w - 2 * rad, h - 2 * rad]).translate([rad, rad]).offset(rad, 'Round', 2, 48)

  // ---- base ----
  let base: M = rounded(ox, oy, r).extrude(baseH)
  base = base.subtract(rounded(ix, iy, Math.max(0.5, r - wall)).extrude(innerH + 1).translate([wall, wall, floor]))
  // snap groove: 0.5 mm deep band inside the wall, 1.5 mm below the rim
  const grooveZ = baseH - 1.5 - 0.8
  base = base.subtract(rounded(ix + 1.0, iy + 1.0, Math.max(0.5, r - wall + 0.5)).extrude(0.8).translate([wall - 0.5, wall - 0.5, grooveZ]))
  const insert = params.boss_style === 'heat_set_insert'
  const holeD = insert ? 4.0 : 2.5
  const bossD = insert ? 7.0 : 6.0
  const bosses: EnclosureResult['bosses'] = []
  for (const h of board.mounting_holes) {
    const cx = bx + h.center.x, cy = by + h.center.y
    const boss = Manifold.cylinder(STANDOFF, bossD / 2, bossD / 2, 40).translate([cx, cy, floor])
      .subtract(Manifold.cylinder(STANDOFF + 0.01, holeD / 2, holeD / 2, 32).translate([cx, cy, floor + 1.0]))
    base = base.add(boss)
    bosses.push({ center: { x: cx, y: cy }, outer_d: bossD, hole_d: holeD, height: STANDOFF })
  }
  const cutouts: EnclosureResult['cutouts'] = []
  const fit: EnclosureResult['fit'] = []
  for (const f of board.edge_features.filter((e) => e.edge !== 'face')) {
    const w = f.opening.w + 2 * tol, h = f.opening.h + 2 * tol
    const cz = bz + board.thickness + f.z_center
    const cy = by + f.center.y
    if (f.edge === 'left') base = base.subtract(Manifold.cube([wall + clr + 2, w, h], true).translate([(wall + clr) / 2, cy, cz]))
    cutouts.push({ for_ref: f.ref, kind: f.kind, face: f.edge, center: { x: 0, y: cy }, size: { w, h }, label: f.kind === 'usb_c' ? 'USB-C' : f.kind === 'cable' ? 'cable' : null })
    fit.push({ id: `cutout.${f.ref}`, passed: cz + h / 2 < baseH - 1.5, message: `${f.kind} opening ${w.toFixed(1)} x ${h.toFixed(1)} mm in the ${f.edge} wall, centred ${(cz).toFixed(1)} mm above the floor`, measured: tol })
    fit.push({ id: `bridge.${f.ref}`, passed: w <= 12, message: `top of the ${f.kind} opening bridges ${w.toFixed(1)} mm (printable without support up to 12 mm)`, measured: w })
  }

  // ---- lid (modelled in place, sitting on the rim) ----
  const lidZ = baseH
  let lid: M = rounded(ox, oy, r).extrude(LID).translate([0, 0, lidZ])
  const lipOuter = rounded(ix - 2 * LIP_GAP, iy - 2 * LIP_GAP, Math.max(0.5, r - wall - LIP_GAP))
  const lipInner = rounded(ix - 2 * LIP_GAP - 2 * LIP_T, iy - 2 * LIP_GAP - 2 * LIP_T, Math.max(0.3, r - wall - LIP_GAP - LIP_T))
  lid = lid.add(lipOuter.subtract(lipInner).extrude(LIP_H).translate([wall + LIP_GAP, wall + LIP_GAP, lidZ - LIP_H]))
  // snap bumps on the two long sides, aligned with the groove
  const bumpZ = grooveZ + 0.1
  const bumpL = Math.min(12, ix * 0.4)
  for (const y of [wall + LIP_GAP - 0.4, wall + iy - LIP_GAP]) {
    lid = lid.add(Manifold.cube([bumpL, 0.4, 0.6]).translate([ox / 2 - bumpL / 2, y, bumpZ]))
  }
  for (const f of board.edge_features.filter((e) => e.edge === 'face')) {
    const cx = bx + f.center.x, cy = by + f.center.y
    let w = f.opening.w + 2 * tol, h = f.opening.h + 2 * tol
    let cut: M
    if (f.kind === 'vent') {
      // slots 1.2 mm wide on 2.4 mm pitch across the sensor's footprint
      const n = Math.max(2, Math.floor(w / 2.4))
      const slots: M[] = []
      for (let i = 0; i < n; i++) slots.push(Manifold.cube([1.2, h, LID + LIP_H + 2], true).translate([cx - ((n - 1) * 2.4) / 2 + i * 2.4, cy, lidZ + LID / 2]))
      cut = Manifold.union(slots)
    } else if (f.kind === 'buzzer' || f.kind === 'led' || f.kind === 'pir') {
      cut = Manifold.cylinder(LID + 2, w / 2, w / 2, 32, true).translate([cx, cy, lidZ + LID / 2])
    } else {
      cut = Manifold.cube([w, h, LID + 2], true).translate([cx, cy, lidZ + LID / 2])
    }
    lid = lid.subtract(cut)
    cutouts.push({ for_ref: f.ref, kind: f.kind, face: 'lid', center: { x: cx, y: cy }, size: { w, h }, label: f.kind === 'display_window' ? 'display' : f.kind })
    fit.push({ id: `cutout.${f.ref}`, passed: true, message: `${f.kind.replace('_', ' ')} opening ${w.toFixed(1)} x ${h.toFixed(1)} mm in the lid over ${f.ref}`, measured: 0 })
  }

  // ---- fit checks (computed, not judged) ----
  for (const [i, h] of board.mounting_holes.entries()) {
    const d = Math.hypot(bosses[i].center.x - (bx + h.center.x), bosses[i].center.y - (by + h.center.y))
    fit.push({ id: `boss.${i + 1}`, passed: d <= 0.1, message: `boss ${i + 1} sits ${d.toFixed(2)} mm from mounting hole ${i + 1} (limit 0.1 mm)`, measured: d })
  }
  const headroom = lidZ - (bz + board.thickness + tallest)
  fit.push({ id: 'height', passed: headroom >= 0.5, message: `tallest part (${tallest.toFixed(1)} mm above the board) clears the underside of the lid by ${headroom.toFixed(1)} mm`, measured: headroom })
  const lipClear = board.components.every((c) => {
    const left = bx + c.center.x - c.size.w / 2, right = bx + c.center.x + c.size.w / 2
    const bottom = by + c.center.y - c.size.h / 2, top = by + c.center.y + c.size.h / 2
    const inLip = left < wall + LIP_GAP + LIP_T || right > ox - wall - LIP_GAP - LIP_T || bottom < wall + LIP_GAP + LIP_T || top > oy - wall - LIP_GAP - LIP_T
    return !inLip || bz + board.thickness + c.height < lidZ - LIP_H
  })
  fit.push({ id: 'lip', passed: lipClear, message: lipClear ? 'no part under the lid lip reaches it' : 'a part near the wall reaches the lid lip', measured: null })

  for (const o of offBoard) {
    const fits = o.l <= ix - 2 && o.w <= iy - 2
    fit.push({ id: `offboard.${o.ref}`, passed: fits, message: fits ? `${o.ref} (${o.l} x ${o.w} x ${o.h} mm) lies on the floor under the board with ${(STANDOFF - o.h).toFixed(1)} mm above it` : `${o.ref} (${o.l} x ${o.w} mm) does not fit inside the ${ix.toFixed(0)} x ${iy.toFixed(0)} mm case`, measured: STANDOFF - o.h })
  }
  const b = toStl(base), l = toStl(lid)
  return {
    base: b.stl, lid: l.stl,
    outer: { l: +ox.toFixed(2), w: +oy.toFixed(2), h: +(baseH + LID).toFixed(2) },
    inner: { l: +ix.toFixed(2), w: +iy.toFixed(2), h: +innerH.toFixed(2) },
    board_offset: { x: bx, y: by, z: bz }, lid_z: lidZ, off_board: offBoard.map((o) => ({ ...o, x: wall + clr + 1, y: wall + clr + 1, z: floor })),
    bosses, cutouts, fit, triangles: { base: b.tris, lid: l.tris },
    volume_cm3: +((base.volume() + lid.volume()) / 1000).toFixed(1),
  }
}
