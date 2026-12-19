/**
 * Parametric enclosure from BoardGeometry (manifold-3d CSG). Base: walls, bosses under every
 * mounting hole, a snap groove, wall cutouts for edge connectors. Lid: plate + snap lip with
 * bumps, face openings (display window, vent slots, buzzer/LED/button holes).
 * Shapes:
 *  - box / rounded (pillow lid)
 *  - mouse: an ergonomic egg outline (narrow nose, wide palm), a domed shell whose front is split
 *    into left and right click panels that flex onto the switches through nubs, a slot for the
 *    scroll wheel, thumb buttons through the left wall, the sensor lens through the floor.
 *  - keyboard layouts: the lid is the switch plate, 1.5 mm thick with its top 5 mm above the board
 *    (the MX standard), 14 mm switch holes and stabilizer cutouts for long keys, USB-C in the back.
 * Small printed parts (button caps, thumb buttons, the wheel) come as a third STL laid flat.
 * All print without supports: base on its floor, lid upside down, small parts as laid out.
 */
import Module from 'manifold-3d'
import type { BoardGeometry, EnclosureParams } from '@/lib/schemas'
import { stabOffset } from '@/lib/device/keyboard'

type Wasm = Awaited<ReturnType<typeof Module>>
type M = InstanceType<Wasm['Manifold']>
type CS = InstanceType<Wasm['CrossSection']>
let wasmP: Promise<Wasm> | null = null
async function wasm(): Promise<Wasm> {
  if (!wasmP) wasmP = Module().then((m) => { m.setup(); return m })
  return wasmP
}

export const DEFAULT_PARAMS: EnclosureParams = {
  wall: 2.0, floor: 2.0, clearance: 1.0, cutout_tolerance: 0.3,
  lid_style: 'snap_fit', boss_style: 'heat_set_insert', label: '', corner_radius: 3, fit: 'standard', color: 'black', shape: 'box', mount: 'none', finish: 'matte',
}
const STANDOFF_MIN = 5 // board bottom above the floor
const LIP_H = 3.0
const LIP_T = 1.2
const LIP_GAPS = { tight: 0.15, standard: 0.25, loose: 0.35 } as const
const TOP_CLEAR = 1.5
/** MX: plate top 5.0 mm above the board, 1.5 mm plate, 14 mm switch holes. */
const PLATE_T = 1.5
const PLATE_ABOVE_BOARD = 5.0 - PLATE_T
const SWITCH_HOLE = 14.0
/** Mouse: peak height and the scroll wheel. */
const MOUSE_HEIGHT = 38
const WHEEL_W = 7

export interface Printed { kind: 'button_cap' | 'side_cap' | 'wheel'; ref: string; x: number; y: number; z: number; d: number; h: number; w?: number }

export interface EnclosureResult {
  origin_x: number
  trim?: { z: number; thickness: number; color: string }
  trimStl?: Uint8Array
  base: Uint8Array; lid: Uint8Array; parts: Uint8Array | null
  outer: { l: number; w: number; h: number }; inner: { l: number; w: number; h: number }
  board_offset: { x: number; y: number; z: number }; lid_z: number; lid_t: number
  off_board: (OffBoard & { x: number; y: number; z: number })[]
  bosses: { center: { x: number; y: number }; outer_d: number; hole_d: number; height: number }[]
  cutouts: { for_ref: string; kind: string; face: string; center: { x: number; y: number }; size: { w: number; h: number }; label: string | null }[]
  fit: { id: string; passed: boolean; message: string; measured: number | null }[]
  printed: Printed[]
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

export interface OffBoard { ref: string; l: number; w: number; h: number; feature?: string | null }

export async function generateEnclosure(board: BoardGeometry, params: EnclosureParams = DEFAULT_PARAMS, offBoard: OffBoard[] = []): Promise<EnclosureResult> {
  const { Manifold, CrossSection } = await wasm()
  const { wall, floor, clearance: clr, cutout_tolerance: tol } = params
  const keyboard = board.layout === 'keyboard'
  const shape = keyboard ? 'box' : board.layout === 'mouse' ? 'mouse' : params.shape ?? 'box'
  const mouse = shape === 'mouse'
  /** Soft convex shells: the outline is a curve, the board is fitted inside it. */
  const curvy = shape === 'puck' || shape === 'pebble' || shape === 'capsule'
  const profile = params.profile
  const diffuser = profile === 'lamp' && shape === 'puck'
  const LID = keyboard ? PLATE_T : diffuser ? 1.6 : 2.0
  const LIP_GAP = LIP_GAPS[params.fit ?? 'standard']
  const bw = board.outline.width, bh = board.outline.height
  const keyRefs = new Set(board.edge_features.filter((f) => f.kind === 'key').map((f) => f.ref))
  const heightOf = (c: BoardGeometry['components'][number]) => keyRefs.has(c.ref) ? 0 : c.height
  const tallest = Math.max(0, ...board.components.map(heightOf))
  // Off-board parts (a LiPo cell, a mouse sensor) lie on the floor under the board: raise the board above them.
  const STANDOFF = Math.max(STANDOFF_MIN, ...offBoard.map((o) => o.h + 2))
  const lensParts = offBoard.filter((o) => o.feature === 'lens_bottom')
  const fit: EnclosureResult['fit'] = []
  const cutouts: EnclosureResult['cutouts'] = []
  const printed: Printed[] = []

  // ---- outline ----
  const radiusFor = (ox: number, oy: number) => shape === 'rounded' ? Math.max(params.corner_radius ?? 3, Math.min(ox, oy) * 0.2) : Math.max(wall + 0.6, params.corner_radius ?? 3)
  const roundedRect = (w: number, h: number, rad: number) => {
    const rr = Math.max(0.3, Math.min(rad, w / 2 - 0.2, h / 2 - 0.2))
    return CrossSection.square([w - 2 * rr, h - 2 * rr]).translate([rr, rr]).offset(rr, 'Round', 2, 64)
  }
  /** Egg: a narrow, flat-fronted nose hulled with a wide palm ellipse behind the middle. */
  const egg = (OX: number, OY: number) => {
    const rf = 0.12 * OY
    const fy = 0.42 * OY - rf
    return CrossSection.hull([
      CrossSection.circle(rf, 48).translate([rf, OY / 2 - fy]),
      CrossSection.circle(rf, 48).translate([rf, OY / 2 + fy]),
      CrossSection.circle(1, 128).scale([0.4 * OX, OY / 2]).translate([0.6 * OX, OY / 2]),
    ])
  }
  const contains = (outer: CS, inner: CS) => inner.subtract(outer).area() < 0.05
  /** Ellipse filling OX x OY (a circle when square): the puck. */
  const ellipse = (OX: number, OY: number) => CrossSection.circle(1, 160).scale([OX / 2, OY / 2]).translate([OX / 2, OY / 2])
  /** Superellipse |x|^n + |y|^n = 1 with n = 3.2: a soft squircle, the pebble. */
  const squircle = (OX: number, OY: number) => {
    const n = 3.2, pts: [number, number][] = []
    for (let i = 0; i < 160; i++) {
      const t = (i / 160) * 2 * Math.PI, c = Math.cos(t), s = Math.sin(t)
      pts.push([OX / 2 + (OX / 2) * Math.sign(c) * Math.abs(c) ** (2 / n), OY / 2 + (OY / 2) * Math.sign(s) * Math.abs(s) ** (2 / n)])
    }
    return new CrossSection([pts])
  }
  /** Stadium: a pill with fully round ends, the capsule. */
  const stadium = (OX: number, OY: number) => roundedRect(OX, OY, Math.min(OX, OY) / 2 - 0.05)

  let ix = bw + 2 * clr, iy = bh + 2 * clr
  for (const o of offBoard) { ix = Math.max(ix, o.l + 4); iy = Math.max(iy, o.w + 4) }
  let ox: number, oy: number, bx: number, by: number
  let outline: (d: number) => CS
  /** Width cut off the left of a soft shell to give a connector a flat face. */
  let flatCut = 0
  if (mouse) {
    // Grow the egg until the board fits with its front edge near the nose (short USB tunnel).
    ox = Math.max(ix + 2 * wall + 22, 116); oy = Math.max(iy + 2 * wall + 18, 64)
    bx = wall + clr; by = (oy - bh) / 2
    for (let k = 0; k < 80; k++) {
      by = (oy - bh) / 2
      const inner = egg(ox, oy).offset(-(wall + clr), 'Round', 2, 48)
      let found = -1
      for (let x = wall + clr; x <= wall + clr + 6; x += 0.5) if (contains(inner, CrossSection.square([bw, bh]).translate([x, by]))) { found = x; break }
      if (found >= 0) { bx = found; break }
      if (k % 2) oy += 2; else ox += 3
    }
    const E = egg(ox, oy)
    outline = (d: number) => (d <= 0 ? E : E.offset(-d, 'Round', 2, 48))
    ix = ox - 2 * wall; iy = oy - 2 * wall
  } else if (curvy) {
    const S = shape === 'puck' ? ellipse : shape === 'pebble' ? squircle : stadium
    // A near-square board gets a round puck; a long one an oval.
    const round = shape === 'puck' && (diffuser || profile === 'plant' || profile === 'tracker' || Math.max(ix, iy) / Math.min(ix, iy) < 1.5)
    // A connector on the board's left edge gets a flat face in the shell right in front of it,
    // so a plug reaches it (6.5 mm); the board itself sits centred.
    const toWall = board.edge_features.some((e) => e.edge === 'left')
    const offL = offBoard.filter((o) => o.feature !== 'lens_bottom')
    const offRow = offL.length ? { l: offL.reduce((s, o) => s + o.l, 0) + 2 * (offL.length - 1), w: Math.max(...offL.map((o) => o.w)) } : null
    ox = bw + 2 * (wall + clr); oy = bh + 2 * (wall + clr)
    if (round) ox = oy = Math.max(ox, oy)
    bx = wall + clr; by = (oy - bh) / 2
    for (let k = 0; k < 200; k++) {
      by = (oy - bh) / 2
      const inner = S(ox, oy).offset(-(wall + clr), 'Round', 2, 48)
      const offOk = !offRow || contains(inner, CrossSection.square([offRow.l, offRow.w]).translate([(ox - offRow.l) / 2, (oy - offRow.w) / 2]))
      const centred = (ox - bw) / 2
      if (offOk && contains(inner, CrossSection.square([bw, bh]).translate([centred, by]))) { bx = centred; break }
      ox *= 1.025; oy *= 1.025
    }
    const flat = toWall ? Math.max(0, bx - Math.min(wall + clr + 2, 6)) : 0
    flatCut = flat
    const E = flat > 0 ? S(ox, oy).intersect(CrossSection.square([ox + 2, oy + 2]).translate([flat, -1])) : S(ox, oy)
    outline = (d: number) => (d <= 0 ? E : E.offset(-d, 'Round', 2, 48))
    ix = ox - 2 * wall; iy = oy - 2 * wall
  } else {
    // Rounded shapes: the board's corners must clear the curved inner wall, so the case grows to fit.
    const cornerInset = (ixv: number, iyv: number) => {
      const ri = Math.max(0.3, radiusFor(ixv + 2 * wall, iyv + 2 * wall) - wall)
      const dy = Math.max(0, bh / 2 + clr - (iyv / 2 - ri))
      return dy >= ri ? Infinity : ri - Math.sqrt(ri * ri - dy * dy)
    }
    // Make space across the board first. Widening alone can bury the
    // connector behind a rounded corner, out of reach of the plug.
    if (!keyboard && board.edge_features.some(e => e.edge === 'left')) {
      for (let k = 0; k < 100 && wall + cornerInset(ix, iy) > 6; k++) iy += 1
    }
    for (let k = 0; k < 40; k++) {
      const inset = cornerInset(ix, iy)
      if (inset === Infinity) { iy += 4; continue }
      if (ix >= bw + 2 * clr + 2 * inset) break
      ix = bw + 2 * clr + 2 * inset + 0.5
    }
    const frontInset = Math.min(cornerInset(ix, iy), (ix - bw) / 2)
    ox = ix + 2 * wall; oy = iy + 2 * wall
    const r = radiusFor(ox, oy)
    outline = (d: number) => roundedRect(ox - 2 * d, oy - 2 * d, r - d).translate([d, d])
    // The board sits against the front wall (its connectors face out) and centred across.
    bx = wall + Math.max(clr, frontInset)
    by = keyboard ? wall + clr : (oy - bh) / 2
  }

  // ---- heights ----
  const bz = floor + STANDOFF
  const boardTop = bz + board.thickness
  // Wall openings sit below the snap groove (except a keyboard's, which notch into the plate edge).
  const edgeTop = keyboard ? 0 : Math.max(0, ...board.edge_features.filter((e) => e.edge !== 'face').map((e) => e.z_center + e.opening.h / 2 + params.cutout_tolerance))
  const innerH = keyboard
    ? STANDOFF + board.thickness + PLATE_ABOVE_BOARD
    : mouse
      // The dome gives the tall parts room; the rim only has to clear what sits near the walls.
      ? Math.max(STANDOFF + board.thickness + 7 + 1, STANDOFF + board.thickness + edgeTop + 1.5 + 0.8 + 1.0)
      : Math.max(STANDOFF + board.thickness + tallest + TOP_CLEAR, STANDOFF + board.thickness + edgeTop + 1.5 + 0.8 + 1.0)
  const baseH = floor + innerH
  // Extra height of a domed lid above its rim.
  const small = Math.min(ox, oy)
  const dome = mouse ? Math.max(12, MOUSE_HEIGHT - baseH - LID)
    : diffuser ? small * 0.42
    : profile === 'plant' && shape === 'puck' ? 4
    : shape === 'rounded' ? Math.min(8, Math.max(3, small * 0.1))
    : shape === 'puck' ? Math.min(7, Math.max(3, small * 0.11))
    : shape === 'pebble' ? Math.min(12, Math.max(4, small * 0.16))
    : shape === 'capsule' ? Math.min(9, Math.max(3, small * 0.14))
    : 0
  /** Every shape but a box (and a keyboard) gets a rounded bottom edge. */
  const soft = !keyboard && shape !== 'box'

  // ---- base ----
  // Rounded bottom edge: a quarter-ellipse 2.5 mm tall, 1.2 mm in (the walls are convex, so a hull of layers).
  const FIL = 2.5, FIL_IN = 1.2
  let base: M = soft
    ? Manifold.hull([
      ...[0, 1, 2, 3, 4].map((k) => { const t = (k / 5) * Math.PI / 2; return outline(FIL_IN * (1 - Math.sin(t))).extrude(0.01).translate([0, 0, FIL * (1 - Math.cos(t))]) }),
      outline(0).extrude(baseH - FIL).translate([0, 0, FIL]),
    ])
    : outline(0).extrude(baseH)
  base = base.subtract(outline(wall).extrude(innerH + 1).translate([0, 0, floor]))
  // A shallow reveal separates the two halves and protects the lid seam.
  if (profile && soft && !mouse) {
    const groove = outline(0).subtract(outline(.38)).extrude(.72).translate([0, 0, baseH - .72])
    base = base.subtract(groove)
  }
  // snap groove: 0.5 mm deep band inside the wall, 1.5 mm below the rim
  const grooveZ = baseH - 1.5 - 0.8
  base = base.subtract(outline(wall - 0.5).extrude(0.8).translate([0, 0, grooveZ]))
  const insert = params.boss_style === 'heat_set_insert'
  const holeD = insert ? 4.0 : 2.5
  const bossD = insert ? 7.0 : 6.0
  const bosses: EnclosureResult['bosses'] = []
  for (const h of board.mounting_holes) {
    const cx = bx + h.center.x, cy = by + h.center.y
    const boss = Manifold.cylinder(STANDOFF, bossD / 2, bossD / 2, 40).translate([cx, cy, floor])
      .subtract(Manifold.cylinder(STANDOFF + 0.01, holeD / 2, holeD / 2, 32).translate([cx, cy, floor + 1.0]))
    base = base.add(soft ? boss.intersect(outline(wall * 0.5).extrude(baseH)) : boss)
    bosses.push({ center: { x: cx, y: cy }, outer_d: bossD, hole_d: holeD, height: STANDOFF })
  }

  /** Inner wall position along y at a given x (for parts that reach through the side wall). */
  const innerYAt = (x: number) => {
    const strip = outline(wall).intersect(CrossSection.square([0.4, oy + 2]).translate([x - 0.2, -1]))
    const b = strip.bounds()
    return strip.isEmpty() ? wall : b.min[1]
  }

  const lidCuts: M[] = []
  for (const f of board.edge_features.filter((e) => e.edge !== 'face')) {
    const w = f.opening.w + 2 * tol, h = f.opening.h + 2 * tol
    const cz = boardTop + f.z_center
    if (f.edge === 'left') {
      const cy = by + f.center.y
      base = base.subtract(Manifold.cube([bx + 2, w, h], true).translate([bx / 2, cy, cz]))
      cutouts.push({ for_ref: f.ref, kind: f.kind, face: 'left', center: { x: 0, y: cy }, size: { w, h }, label: f.kind === 'usb_c' ? 'USB-C' : f.kind === 'cable' ? 'cable' : f.kind === 'card' ? 'card slot' : null })
      fit.push({ id: `cutout.${f.ref}`, passed: cz + h / 2 < baseH - 1.5, message: `${f.kind.replace('_', ' ')} opening ${w.toFixed(1)} x ${h.toFixed(1)} mm in the ${mouse ? 'nose' : 'left wall'}, centred ${cz.toFixed(1)} mm above the floor`, measured: tol })
      fit.push({ id: `bridge.${f.ref}`, passed: w <= 12, message: `top of the ${f.kind.replace('_', ' ')} opening bridges ${w.toFixed(1)} mm (printable without support up to 12 mm)`, measured: w })
      if (f.kind === 'usb_c') {
        // The wall is curved on soft shapes: measure from where it really is at this height across.
        const strip = outline(0).intersect(CrossSection.square([ox + 2, 0.4]).translate([-1, cy - 0.2]))
        const recess = bx - (strip.isEmpty() ? 0 : strip.bounds().min[0])
        fit.push({ id: `recess.${f.ref}`, passed: recess <= 6.5, message: `USB-C receptacle front sits ${recess.toFixed(1)} mm inside the outer wall (a standard plug reaches 6.5 mm)`, measured: recess })
      }
    } else if (f.edge === 'top') {
      // Back wall (keyboards): the opening runs through the wall and notches the plate's edge and lip.
      const cx = bx + f.center.x
      const yIn = by + bh - 3
      const cut = Manifold.cube([w, oy - yIn + 2, h + 0.01], false).translate([cx - w / 2, yIn, cz - h / 2])
      base = base.subtract(cut)
      if (keyboard) lidCuts.push(Manifold.cube([w, oy - yIn + 2, cz + h / 2 + 0.6 - (baseH - LIP_H)], false).translate([cx - w / 2, yIn, baseH - LIP_H - 0.01]))
      cutouts.push({ for_ref: f.ref, kind: f.kind, face: 'back', center: { x: cx, y: oy }, size: { w, h }, label: f.kind === 'usb_c' ? 'USB-C' : null })
      fit.push({ id: `cutout.${f.ref}`, passed: true, message: `${f.kind.replace('_', ' ')} opening ${w.toFixed(1)} x ${h.toFixed(1)} mm in the back wall${keyboard ? ', notched into the plate edge above it' : ''}`, measured: tol })
    } else if (f.edge === 'bottom') {
      // Left side wall (a mouse's thumb buttons): an opening and a printed button that slides in from inside.
      const cx = bx + f.center.x
      const yWall = innerYAt(cx)
      const hole = Manifold.cube([w, yWall + 3, h], true).translate([cx, yWall / 2 - 0.5, cz])
      base = base.subtract(hole)
      const reach = by + f.center.y - yWall + wall + 1.2 // from 1.2 mm proud of the wall to the plunger
      printed.push({ kind: 'side_cap', ref: f.ref, x: cx, y: (by + f.center.y + (yWall - wall - 1.2)) / 2, z: cz, d: h - 0.6, h: reach, w: w - 0.6 })
      cutouts.push({ for_ref: f.ref, kind: 'side_button', face: 'side', center: { x: cx, y: 0 }, size: { w, h }, label: 'thumb button' })
      fit.push({ id: `cutout.${f.ref}`, passed: cz + h / 2 < baseH - 1.5, message: `thumb button opening ${w.toFixed(1)} x ${h.toFixed(1)} mm in the left wall; printed button ${reach.toFixed(1)} mm long reaches the switch`, measured: reach })
    }
  }

  // Off-board parts: a mouse sensor sits centred under the hand with its lens through the floor;
  // anything else (a battery) lies at the back.
  const placedOff: EnclosureResult['off_board'] = []
  let backX = ox - wall - clr - 1
  for (const o of offBoard) {
    if (o.feature === 'lens_bottom') {
      const x = ox * 0.5 - o.l / 2, y = oy / 2 - o.w / 2
      placedOff.push({ ...o, x, y, z: floor })
      base = base.subtract(Manifold.cube([10, 8, floor + 2], true).translate([ox * 0.5, oy / 2, floor / 2]))
      cutouts.push({ for_ref: o.ref, kind: 'lens_bottom', face: 'floor', center: { x: ox * 0.5, y: oy / 2 }, size: { w: 10, h: 8 }, label: 'sensor lens' })
      fit.push({ id: `lens.${o.ref}`, passed: true, message: `optical sensor lens opening 10 x 8 mm in the floor, centred under the palm`, measured: null })
    } else if (curvy) {
      const offL = offBoard.filter((q) => q.feature !== 'lens_bottom')
      const rowL = offL.reduce((s, q) => s + q.l, 0) + 2 * (offL.length - 1)
      const before = offL.slice(0, offL.indexOf(o)).reduce((s, q) => s + q.l + 2, 0)
      placedOff.push({ ...o, x: (ox - rowL) / 2 + before, y: oy / 2 - o.w / 2, z: floor })
    } else {
      backX -= o.l
      const x = Math.max(wall + clr + 1, backX), y = oy / 2 - o.w / 2
      placedOff.push({ ...o, x, y, z: floor })
      backX -= 2
    }
  }
  if (mouse) {
    // Four shallow pockets for PTFE glide feet.
    for (const [fx, fy] of [[0.14, 0.3], [0.14, 0.7], [0.86, 0.28], [0.86, 0.72]])
      base = base.subtract(Manifold.cylinder(0.8, 4, 4, 32).translate([ox * fx, oy * fy, -0.01]))
    fit.push({ id: 'glides', passed: true, message: 'four 8 mm pockets, 0.8 mm deep, for PTFE mouse feet', measured: null })
  }
  if (keyboard) {
    // Pockets for stick-on rubber feet: taller ones at the back give a typing angle.
    for (const [fx, fy] of [[0.08, 0.15], [0.92, 0.15], [0.08, 0.85], [0.92, 0.85]])
      base = base.subtract(Manifold.cylinder(0.6, 5.2, 5.2, 32).translate([ox * fx, oy * fy, -0.01]))
    fit.push({ id: 'feet', passed: true, message: 'four 10 mm pockets for rubber feet; use taller feet at the back for a typing angle', measured: null })
  }
  if (params.mount === 'wall') {
    for (const fx of [0.3, 0.7]) {
      const kx = ox * fx, ky = oy * 0.62
      base = base.subtract(Manifold.cylinder(floor + 2, 4, 4, 32).translate([kx, ky, -1]))
      base = base.subtract(Manifold.cube([4.2, 8, floor + 2], true).translate([kx, ky + 4, floor / 2]))
    }
    cutouts.push({ for_ref: 'case', kind: 'keyhole', face: 'floor', center: { x: ox / 2, y: oy * 0.62 }, size: { w: 8, h: 12 }, label: 'wall keyholes' })
    fit.push({ id: 'mount.wall', passed: true, message: `two keyhole slots ${(ox * 0.4).toFixed(0)} mm apart for M3/#6 screw heads`, measured: null })
  }
  if (params.mount === 'strap') {
    for (const end of [0, 1]) {
      const sx = end ? ox : -5
      const loop = Manifold.cube([5, 26, 6]).translate([sx, oy / 2 - 13, 0])
        .subtract(Manifold.cube([2.6, 22.4, 8]).translate([sx + (end ? 0.6 : 1.8), oy / 2 - 11.2, -1]))
      base = base.add(loop)
    }
    cutouts.push({ for_ref: 'case', kind: 'strap', face: 'ends', center: { x: ox / 2, y: oy / 2 }, size: { w: 22, h: 2.6 }, label: '22 mm strap loops' })
    fit.push({ id: 'mount.strap', passed: true, message: 'strap loops on both ends take a 22 mm watch strap', measured: null })
  }

  // ---- lid (modelled in place, sitting on the rim) ----
  const lidZ = baseH
  const inset = diffuser ? small * .42 : profile && !mouse && dome && ['air', 'range', 'weather', 'instrument'].includes(profile)
    ? Math.min(dome * 1.1, small * .16) : Math.min(dome * (curvy ? 2.2 : 1.6), small * (curvy ? 0.3 : 0.28))
  let lid: M
  let outerSolid: M | null = null
  let innerSolid: M | null = null
  // Mouse: the click panels end at the hinge line; their sides are cut free.
  const hingeX = ox * 0.5
  const panelY = Math.min(oy * 0.27, oy / 2 - wall - 3)
  if (!dome) {
    lid = outline(0).extrude(LID).translate([0, 0, lidZ])
  } else if (!mouse) {
    // Elliptical dome profile: vertical at the rim, flat on top (hull of 21 offset layers).
    const solid = (grow: number, z0: number) => Manifold.hull(Array.from({ length: 21 }, (_, k) => {
      const t = (k / 20) * Math.PI / 2
      return outline(grow + inset * (1 - Math.cos(t))).extrude(0.01).translate([0, 0, z0 + (dome + LID - grow) * Math.sin(t)])
    }))
    outerSolid = solid(0, lidZ)
    innerSolid = solid(LID, lidZ - 0.01)
    lid = outerSolid.subtract(innerSolid)
  } else {
    // Mouse shell: the egg outline hulled with an ellipsoid that peaks behind the middle (under the palm).
    const peak = (grow: number) => Manifold.sphere(1, 96).scale([ox * 0.3 - grow, oy * 0.42 - grow, dome + LID - grow]).translate([ox * 0.62, oy / 2, lidZ])
    const shell = (grow: number) => Manifold.hull([outline(grow).extrude(0.01).translate([0, 0, lidZ]), peak(grow)])
      .intersect(Manifold.cube([ox + 2, oy + 2, dome + LID + 2]).translate([-1, -1, lidZ]))
    outerSolid = shell(0)
    innerSolid = shell(LID).translate([0, 0, -0.01])
    lid = outerSolid.subtract(innerSolid)
  }
  const top = lidZ + LID + dome + 2
  let lip = outline(wall + LIP_GAP).subtract(outline(wall + LIP_GAP + LIP_T)).extrude(LIP_H).translate([0, 0, lidZ - LIP_H])
  // The click panels must flex: no lip under them.
  if (mouse) lip = lip.subtract(Manifold.cube([hingeX + 1, 2 * panelY + 2, LIP_H + 2]).translate([-1, oy / 2 - panelY - 1, lidZ - LIP_H - 1]))
  lid = lid.add(lip)
  // snap bumps on the two long sides, aligned with the groove
  const bumpZ = grooveZ + 0.1
  const bumpL = Math.min(12, ix * 0.4)
  for (const side of [0, 1]) {
    const bxc = mouse ? ox * 0.72 : ox / 2
    const yWall = side ? oy - innerYAt(bxc) : innerYAt(bxc)
    const y = side ? yWall - LIP_GAP : yWall + LIP_GAP - 0.4
    lid = lid.add(Manifold.cube([bumpL, 0.4, 0.6]).translate([bxc - bumpL / 2, y, bumpZ]))
  }

  if (mouse) {
    // Free the two click panels: a centre split and a cut down each side, from the nose to the hinge.
    for (const sy of [oy / 2, oy / 2 - panelY, oy / 2 + panelY])
      lid = lid.subtract(Manifold.cube([hingeX + 1, 1.2, dome + LID + 6]).translate([-1, sy - 0.6, lidZ - LIP_H - 1]))
    cutouts.push({ for_ref: 'case', kind: 'button_split', face: 'lid', center: { x: hingeX / 2, y: oy / 2 }, size: { w: hingeX, h: 2 * panelY }, label: 'left and right click panels' })
    fit.push({ id: 'panels', passed: true, message: `left and right click panels ${hingeX.toFixed(0)} mm long, ${panelY.toFixed(0)} mm wide, hinged at the palm`, measured: hingeX })
  }

  /** Height of the shell's outer (or inner) surface above (x, y), by slicing. */
  const surfaceZ = (solid: M, x: number, y: number) => {
    const probe = CrossSection.square([0.3, 0.3]).translate([x - 0.15, y - 0.15])
    let lo = lidZ, hi = lidZ + dome + LID + 1
    for (let i = 0; i < 18; i++) {
      const mid = (lo + hi) / 2
      if (solid.slice(mid).intersect(probe).area() > 0.01) lo = mid
      else hi = mid
    }
    return lo
  }

  const cutH = top - lidZ + 2
  let plateNote = ''
  for (const f of board.edge_features.filter((e) => e.edge === 'face')) {
    const cx = bx + f.center.x, cy = by + f.center.y
    const w = f.opening.w + 2 * tol, h = f.opening.h + 2 * tol
    const zMid = lidZ + cutH / 2 - 1
    let cut: M | null
    if (f.kind === 'key') {
      // Switch plate hole, plus stabilizer cutouts for keys of 2u and wider.
      const s = SWITCH_HOLE + 0.1
      const parts: M[] = [Manifold.cube([s, s, cutH], true).translate([cx, cy, zMid])]
      const d = stabOffset(f.key_u ?? 1)
      if (d) for (const sx of [-d, d]) parts.push(Manifold.cube([6.75, 12.3, cutH], true).translate([cx + sx, cy - 0.6, zMid]))
      lid = lid.subtract(Manifold.union(parts))
      cutouts.push({ for_ref: f.ref, kind: 'key', face: 'plate', center: { x: cx, y: cy }, size: { w: s, h: s }, label: f.label ?? null })
      continue
    } else if (f.kind === 'click') {
      // A nub under the click panel that rests 0.3 mm above the switch's plunger.
      if (outerSolid) {
        const zTop = boardTop + f.z_center + 0.3
        const nub = Manifold.cylinder(dome + LID + 4, 2.2, 2.2, 24).translate([cx, cy, zTop]).intersect(outerSolid)
        lid = lid.add(nub)
        const len = surfaceZ(innerSolid!, cx, cy) - zTop
        fit.push({ id: `nub.${f.ref}`, passed: len > 0.5 && cx < hingeX, message: `click panel presses ${f.ref} through a ${len.toFixed(1)} mm nub; 0.3 mm pre-travel`, measured: len })
      }
      continue
    } else if (f.kind === 'wheel') {
      // A printed wheel on the encoder shaft: its top 3 mm above the shell, its bottom 0.8 mm above the board.
      const surf = outerSolid ? surfaceZ(outerSolid, cx, cy) : lidZ + LID
      const d = Math.min(24, Math.max(14, surf + 3 - (boardTop + 0.8)))
      const axle = surf + 3 - d / 2
      const shaft = axle - boardTop
      cut = Manifold.cube([d + 3, WHEEL_W + 2, cutH], true).translate([cx, cy, zMid])
      printed.push({ kind: 'wheel', ref: f.ref, x: cx, y: cy, z: axle, d: +d.toFixed(1), h: WHEEL_W })
      const ok = shaft >= 5 && shaft <= 13 && axle - d / 2 >= boardTop + 0.5
      fit.push({ id: `wheel.${f.ref}`, passed: ok, message: ok
        ? `scroll wheel ${d.toFixed(0)} mm across, 3 mm proud of the shell: use the ${shaft.toFixed(0)} mm shaft-height wheel encoder`
        : `the scroll wheel needs a ${shaft.toFixed(1)} mm shaft height; mouse encoders come in 5 to 13 mm`, measured: shaft })
    } else if (diffuser && f.kind === 'led') {
      // The translucent dome itself spreads the light. Keep the LED covered.
      continue
    } else if (f.kind === 'vent' && profile && w >= 5 && h >= 5) {
      const vents: M[] = []
      const nx = Math.floor(w / 2.5), ny = Math.floor(h / 2.5)
      for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++)
        vents.push(Manifold.cylinder(cutH, .83, .83, 16, true).translate([cx + (i - (nx - 1) / 2) * 2.5, cy + (j - (ny - 1) / 2) * 2.5, zMid]))
      cut = Manifold.union(vents)
    } else if (f.kind === 'vent') {
      // slots 1.2 mm wide on 2.4 mm pitch across the sensor's footprint
      const n = Math.max(2, Math.floor(w / 2.4))
      const slots: M[] = []
      for (let i = 0; i < n; i++) slots.push(Manifold.cube([1.2, h, cutH], true).translate([cx - ((n - 1) * 2.4) / 2 + i * 2.4, cy, zMid]))
      cut = Manifold.union(slots)
    } else if (f.kind === 'speaker') {
      // Grille: 2 mm holes on a 3.5 mm grid inside the speaker circle.
      const holes: M[] = []
      const rad = w / 2
      for (let dx = -rad; dx <= rad; dx += 3.5) for (let dy = -rad; dy <= rad; dy += 3.5)
        if (Math.hypot(dx, dy) <= rad - 1) holes.push(Manifold.cylinder(cutH, 1, 1, 16, true).translate([cx + dx, cy + dy, zMid]))
      cut = Manifold.union(holes)
    } else if (f.kind === 'button') {
      // Round hole and a printed cap with a flange under the lid that presses the switch.
      const holeD = 7.0
      cut = Manifold.cylinder(cutH, holeD / 2, holeD / 2, 48, true).translate([cx, cy, zMid])
      const lidTopHere = outerSolid ? surfaceZ(outerSolid, cx, cy) : lidZ + LID
      const z0 = boardTop + f.z_center + 0.2
      printed.push({ kind: 'button_cap', ref: f.ref, x: cx, y: cy, z: z0, d: holeD - 0.6, h: lidTopHere + 1.2 - z0 })
    } else if (f.kind === 'display_window') {
      cut = roundedRect(w, h, 1.1).extrude(cutH).translate([cx - w / 2, cy - h / 2, lidZ - 1])
    } else if (['buzzer', 'led', 'pir', 'ir', 'knob', 'stick'].includes(f.kind)) {
      cut = Manifold.cylinder(cutH, w / 2, w / 2, 48, true).translate([cx, cy, zMid])
    } else {
      cut = Manifold.cube([w, h, cutH], true).translate([cx, cy, zMid])
    }
    if (cut) lid = lid.subtract(cut)
    cutouts.push({ for_ref: f.ref, kind: f.kind, face: 'lid', center: { x: cx, y: cy }, size: { w, h }, label: f.kind === 'display_window' ? 'display' : f.kind })
    fit.push({ id: `cutout.${f.ref}`, passed: true, message: `${f.kind.replace('_', ' ')} opening ${w.toFixed(1)} x ${h.toFixed(1)} mm in the ${keyboard ? 'plate' : 'lid'} over ${f.ref}`, measured: 0 })
  }
  for (const c of lidCuts) lid = lid.subtract(c)

  // An optional contrasting, glue-on bezel. Clip its footprint to the flat
  // crown and clear every opening, including vents overlapping a screen surround.
  let trim: EnclosureResult['trim']
  let trimStl: Uint8Array | undefined
  let trimVolume = 0
  if (profile && !keyboard && !mouse && !diffuser) {
    const face = cutouts.filter(c => c.face === 'lid')
    const panels: CS[] = []
    const clearances: CS[] = []
    for (const { kind, center: { x, y }, size: { w, h } } of face) {
      const circle = (r: number) => CrossSection.circle(r, 72).translate([x, y])
      const rect = (ww: number, hh: number, r: number) => roundedRect(ww, hh, r).translate([x - ww / 2, y - hh / 2])
      if (kind === 'display_window') {
        panels.push(profile === 'plant' ? circle(Math.min(small * .24, Math.max(w, h) * 1.02)) : rect(w + 17, h + 13, 5))
      } else if (profile === 'range' && (kind === 'optical' || kind === 'buzzer')) {
        panels.push(circle(Math.max(9.2, w / 2 + 3)))
      } else if (['pir', 'knob', 'stick', 'buzzer', 'button'].includes(kind)) {
        panels.push(circle(w / 2 + (kind === 'button' ? 1.45 : 3.2)))
      }
      clearances.push(['buzzer', 'led', 'button', 'pir', 'ir', 'knob', 'stick'].includes(kind)
        ? circle(w / 2 + .45) : rect(w + 1, h + 1, kind === 'display_window' ? 1.3 : .5))
    }
    if (panels.length) {
      const crown = outline(inset + 1.2)
      const footprint = CrossSection.union(panels).intersect(crown).subtract(CrossSection.union(clearances))
      // Erode narrow slivers and round the remaining exposed corners.
      const plate = footprint.offset(-.45, 'Round').offset(.45, 'Round')
      if (plate.area() > 12) {
        const color = profile === 'plant' ? '#35755e' : profile === 'range' ? '#717b83'
          : profile === 'controls' || profile === 'alarm' ? '#ff6632' : '#22282d'
        trim = { z: lidZ + dome + LID + (dome ? .01 : 0), thickness: .8, color }
        const solid = plate.extrude(trim.thickness)
        trimStl = toStl(solid).stl
        trimVolume = solid.volume()
      }
    }
  }

  // ---- fit checks (computed, not judged) ----
  for (const [i, h] of board.mounting_holes.entries()) {
    const d = Math.hypot(bosses[i].center.x - (bx + h.center.x), bosses[i].center.y - (by + h.center.y))
    fit.push({ id: `boss.${i + 1}`, passed: d <= 0.1, message: `boss ${i + 1} sits ${d.toFixed(2)} mm from mounting hole ${i + 1} (limit 0.1 mm)`, measured: d })
  }
  if (keyboard) {
    const keys = board.edge_features.filter((f) => f.kind === 'key').length
    const tall = board.components.filter((c) => !keyRefs.has(c.ref) && c.height > PLATE_ABOVE_BOARD - 0.2)
    plateNote = tall.length ? `; ${tall.map((c) => c.ref).join(', ')} ${tall.length === 1 ? 'is' : 'are'} taller than the 3.5 mm under the plate` : ''
    fit.push({ id: 'plate', passed: !tall.length, message: `switch plate ${PLATE_T} mm thick, top ${PLATE_ABOVE_BOARD + PLATE_T} mm above the board (MX standard): ${keys} switch holes ${SWITCH_HOLE} mm${plateNote}`, measured: PLATE_ABOVE_BOARD })
  } else if (mouse && innerSolid) {
    for (const c of board.components.filter((q) => q.height > innerH - STANDOFF - board.thickness - 0.5)) {
      const ceiling = surfaceZ(innerSolid, bx + c.center.x, by + c.center.y)
      const room = ceiling - (boardTop + c.height)
      fit.push({ id: `dome.${c.ref}`, passed: room >= 0.5, message: `${c.ref} (${c.height.toFixed(1)} mm tall) clears the inside of the shell by ${room.toFixed(1)} mm`, measured: room })
    }
  } else {
    const headroom = lidZ - (boardTop + tallest)
    fit.push({ id: 'height', passed: headroom >= 0.5, message: `tallest part (${tallest.toFixed(1)} mm above the board) clears the underside of the lid by ${headroom.toFixed(1)} mm`, measured: headroom })
  }
  const lipClear = board.components.every((c) => {
    if (keyRefs.has(c.ref)) return true
    const left = bx + c.center.x - c.size.w / 2, right = bx + c.center.x + c.size.w / 2
    const bottom = by + c.center.y - c.size.h / 2, topY = by + c.center.y + c.size.h / 2
    const inner = outline(wall + LIP_GAP + LIP_T)
    const inLip = !contains(inner, CrossSection.square([right - left, topY - bottom]).translate([left, bottom]))
    return !inLip || boardTop + c.height < lidZ - LIP_H
  })
  fit.push({ id: 'lip', passed: lipClear, message: lipClear ? 'no part under the lid lip reaches it' : 'a part near the wall reaches the lid lip', measured: null })

  for (const o of offBoard) {
    const fits = o.l <= ix - 2 && o.w <= iy - 2
    fit.push({ id: `offboard.${o.ref}`, passed: fits, message: fits ? `${o.ref} (${o.l} x ${o.w} x ${o.h} mm) lies on the floor under the board with ${(STANDOFF - o.h).toFixed(1)} mm above it` : `${o.ref} (${o.l} x ${o.w} mm) does not fit inside the ${ix.toFixed(0)} x ${iy.toFixed(0)} mm case`, measured: STANDOFF - o.h })
  }
  if (lensParts.length > 1) fit.push({ id: 'lens.count', passed: false, message: 'more than one floor sensor: only one lens opening is made', measured: null })

  // ---- small printed parts, laid out flat in a row ----
  const smalls: M[] = []
  let px = 0
  for (const p of printed) {
    if (p.kind === 'button_cap') {
      const flange = Manifold.cylinder(1.0, p.d / 2 + 1.6, p.d / 2 + 1.6, 40)
      const stem = Manifold.cylinder(p.h, p.d / 2, p.d / 2, 40)
      const r = p.d / 2 + 1.6
      smalls.push(flange.add(stem).translate([px + r, r, 0])); px += 2 * r + 4
    } else if (p.kind === 'side_cap') {
      // Lies on its side: a rounded thumb pad, a plunger through the wall, a flange that stops it falling out.
      const pad = Manifold.cube([p.w! + 0.0, 1.2, p.d], false)
      const plunger = Manifold.cube([p.w! - 0.4, p.h - 1.2, p.d - 0.4], false).translate([0.2, 1.2, 0.2])
      const flange = Manifold.cube([p.w! + 3, 1.0, p.d], false).translate([-1.5, wall + 1.2 + 0.2, 0])
      smalls.push(pad.add(plunger).add(flange).translate([px + 1.5, 0, 0])); px += p.w! + 7
    } else {
      // Wheel: a ribbed tyre on a hub with a D-bore for the encoder shaft.
      const r = p.d / 2
      let wheel = Manifold.cylinder(p.h, r, r, 72)
      for (let i = 0; i < 36; i++) wheel = wheel.subtract(Manifold.cube([0.8, 2.4, p.h + 1], true).translate([r * Math.cos(i * Math.PI / 18), r * Math.sin(i * Math.PI / 18), p.h / 2]).rotate([0, 0, 0]))
      const bore = Manifold.cylinder(p.h + 1, 1.6, 1.6, 24).subtract(Manifold.cube([4, 4, p.h + 2]).translate([0.9, -2, -0.5])).translate([0, 0, -0.5])
      smalls.push(wheel.subtract(bore).translate([px + r, r, 0])); px += 2 * r + 4
    }
  }
  const partsStl = smalls.length ? toStl(Manifold.union(smalls)).stl : null

  const b = toStl(base), l = toStl(lid)
  return {
    base: b.stl, lid: l.stl, parts: partsStl, trimStl, trim, origin_x: flatCut,
    outer: { l: +(ox - flatCut).toFixed(2), w: +oy.toFixed(2), h: +(baseH + LID + dome + (trim?.thickness ?? 0)).toFixed(2) },
    inner: { l: +ix.toFixed(2), w: +iy.toFixed(2), h: +innerH.toFixed(2) },
    board_offset: { x: bx, y: by, z: bz }, lid_z: lidZ, lid_t: LID, off_board: placedOff,
    bosses, cutouts, fit, printed, triangles: { base: b.tris, lid: l.tris },
    volume_cm3: +((base.volume() + lid.volume() + trimVolume) / 1000).toFixed(1),
  }
}
