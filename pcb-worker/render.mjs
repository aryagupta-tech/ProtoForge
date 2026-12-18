/**
 * ProtoForge PCB worker (isolated: tscircuit needs zod 3).
 * stdin:  { width, height, holes[], parts[], route }
 * stdout: { ok, stats, errors[], warnings[], routed, pcb_svg, schematic_svg, gerbers{}, drill, pick_place[] }
 */
import { createElement as h } from 'react'
import { RootCircuit } from '@tscircuit/core'
import { fp } from '@tscircuit/footprinter'
import { convertCircuitJsonToPcbSvg, convertCircuitJsonToSchematicSvg } from 'circuit-to-svg'
import {
  convertSoupToGerberCommands, stringifyGerberCommandLayers,
  convertSoupToExcellonDrillCommands, stringifyExcellonDrill,
} from 'circuit-json-to-gerber'

const read = async () => { let s = ''; for await (const c of process.stdin) s += c; return JSON.parse(s) }
const netId = (n) => (/^[0-9]/.test(n) ? `V${n}` : n).replace(/[^A-Za-z0-9_]/g, '_')

/** Approximate pads for parts without a matching built-in footprint (flagged in the report). */
/** HRO TYPE-C-31-M-12 pad x positions (datasheet, mm across the receptacle) by pad name. */
const USBC_PADS = { A1B12: [-3.25, 0.6], A4B9: [-2.45, 0.6], B8: [-1.75, 0.3], A5: [-1.25, 0.3], B7: [-0.75, 0.3], A6: [-0.25, 0.3], A7: [0.25, 0.3], B6: [0.75, 0.3], A8: [1.25, 0.3], B5: [1.75, 0.3], B4A9: [2.45, 0.6], B1A12: [3.25, 0.6] }

function customFootprint(p) {
  if (p.footprint === 'custom:usb_c_16p_hro') {
    // Opening faces -x (the board edge), pads behind the body at +x; datasheet (x, y) maps to (-y, -x).
    const kids = []
    p.pins.forEach((pin, i) => {
      const pad = USBC_PADS[pin.number]
      if (pad) kids.push(h('smtpad', { key: pin.number, shape: 'rect', width: '1.45mm', height: `${pad[1]}mm`, pcbX: '4.045mm', pcbY: `${-pad[0]}mm`, portHints: [`pin${i + 1}`] }))
    })
    const shell = p.pins.findIndex((pin) => pin.number === 'S')
    const slot = (k, x, y, len, padLen) => h('platedhole', { key: k, shape: 'pill', holeWidth: `${len}mm`, holeHeight: '0.6mm', outerWidth: `${padLen}mm`, outerHeight: '1.0mm', pcbX: `${x}mm`, pcbY: `${y}mm`, portHints: shell >= 0 ? [`pin${shell + 1}`] : [] })
    kids.push(slot('s1', 3.475, 4.32, 1.7, 2.1), slot('s2', 3.475, -4.32, 1.7, 2.1), slot('s3', -0.705, 4.32, 1.4, 1.8), slot('s4', -0.705, -4.32, 1.4, 1.8))
    kids.push(h('hole', { key: 'l1', diameter: '0.65mm', pcbX: '2.6mm', pcbY: '2.89mm' }), h('hole', { key: 'l2', diameter: '0.65mm', pcbX: '2.6mm', pcbY: '-2.89mm' }))
    return h('footprint', {}, ...kids)
  }
  if (p.footprint === 'custom:mx_switch') {
    // Cherry MX PCB-mount land pattern: two plated pins, the 4 mm centre post and 1.75 mm guide pins.
    const ph = (k, x, y) => h('platedhole', { key: k, shape: 'circle', holeDiameter: '1.5mm', outerDiameter: '2.4mm', pcbX: `${x}mm`, pcbY: `${y}mm`, portHints: [k] })
    return h('footprint', {},
      ph('pin1', -3.81, 2.54), ph('pin2', 2.54, 5.08),
      h('hole', { key: 'c', diameter: '4mm', pcbX: '0mm', pcbY: '0mm' }),
      h('hole', { key: 'gl', diameter: '1.75mm', pcbX: '-5.08mm', pcbY: '0mm' }),
      h('hole', { key: 'gr', diameter: '1.75mm', pcbX: '5.08mm', pcbY: '0mm' }))
  }
  const n = p.pins.length
  const L = p.body.l, W = p.body.w
  const pads = []
  if (p.edge === 'left') {
    // Edge connector: one row of pads on the board-facing side.
    const pitch = Math.min(1.0, (W - 1) / Math.max(1, n - 1))
    p.pins.forEach((_, i) => pads.push({ x: L / 2 - 0.6, y: (i - (n - 1) / 2) * pitch, w: 1.2, h: Math.max(0.3, pitch * 0.6) }))
  } else if (n <= 8) {
    const per = Math.ceil(n / 2)
    const pitch = Math.min(1.27, (W - 0.6) / Math.max(1, per - 1 || 1))
    // Two rows; small bodies get their pads pushed outward so the rows never touch (>= 0.25 mm apart).
    const cx = Math.max(L / 2 - 0.3, 0.6)
    const w = Math.min(0.9, 2 * (cx - 0.125))
    const h = Math.min(Math.max(0.3, pitch * 0.55), pitch - 0.2)
    p.pins.forEach((_, i) => {
      const side = i < per ? -1 : 1
      const k = i < per ? i : n - 1 - i
      pads.push({ x: side * cx, y: ((per - 1) / 2 - k) * pitch, w, h })
    })
  } else if (Math.min(L, W) < 10) {
    // Small package (QFN/QFP): pads on all four sides, pitch shrunk to fit inside the body.
    const per = Math.ceil(n / 4)
    const pl = 0.7
    // Keep every row clear of the corners so pads on neighbouring sides never touch.
    const pitch = Math.min(0.8, (Math.min(L, W) - 2 * pl - 0.5) / Math.max(1, per - 1))
    const pw = Math.max(0.15, pitch * 0.55)
    let i = 0
    for (let side = 0; side < 4 && i < n; side++)
      for (let k = 0; k < per && i < n; k++, i++) {
        const t = (k - (per - 1) / 2) * pitch
        if (side === 0) pads.push({ x: -L / 2 + pl / 2, y: -t, w: pl, h: pw })
        else if (side === 1) pads.push({ x: t, y: -W / 2 + pl / 2, w: pw, h: pl })
        else if (side === 2) pads.push({ x: L / 2 - pl / 2, y: t, w: pl, h: pw })
        else pads.push({ x: -t, y: W / 2 - pl / 2, w: pw, h: pl })
      }
  } else {
    // Module: pads down the left side, along the bottom, up the right side, pitch shrunk to fit.
    const sides = [Math.ceil(n / 3), Math.floor(n / 3), n - Math.ceil(n / 3) - Math.floor(n / 3)]
    const pitchY = Math.min(0.8, (W - 3) / Math.max(1, Math.max(sides[0], sides[2]) - 1))
    const pitchX = Math.min(0.8, (L - 3) / Math.max(1, sides[1] - 1))
    const ph = Math.max(0.2, Math.min(pitchY, pitchX) * 0.5)
    for (let k = 0; k < sides[0]; k++) pads.push({ x: -L / 2 + 0.4, y: W / 2 - 1.5 - k * pitchY, w: 0.8, h: ph })
    for (let k = 0; k < sides[1]; k++) pads.push({ x: -L / 2 + 1.5 + k * pitchX, y: -W / 2 + 0.4, w: ph, h: 0.8 })
    for (let k = 0; k < sides[2]; k++) pads.push({ x: L / 2 - 0.4, y: -W / 2 + 1.5 + k * pitchY, w: 0.8, h: ph })
  }
  return h('footprint', {}, ...pads.map((pd, i) =>
    h('smtpad', { key: i, shape: 'rect', width: `${pd.w}mm`, height: `${pd.h}mm`, pcbX: `${pd.x}mm`, pcbY: `${pd.y}mm`, portHints: [`pin${i + 1}`] })))
}

/** Pad count of a footprint string, or 0 if the generator does not know it. */
function padCount(s) {
  try { return fp.string(s).circuitJson().filter((e) => /smtpad|plated_hole/.test(e.type)).length } catch { return 0 }
}

/** Real land pattern: labels by pad number, so pin order in the catalog does not matter. */
function labelsByNumber(p) {
  const out = {}
  const seen = new Map()
  for (const pin of p.pins) {
    let base = String(pin.name).replace(/[^A-Za-z0-9_]/g, '_') || `P${pin.number}`
    if (/^[0-9]/.test(base)) base = `P${base}`
    const k = (seen.get(base) ?? 0) + 1
    seen.set(base, k)
    out[`pin${pin.number}`] = k === 1 ? base : `${base}_${k}`
  }
  return out
}

function labels(p) {
  const seen = new Map()
  const out = {}
  p.pins.forEach((pin, i) => {
    let base = String(pin.name).replace(/[^A-Za-z0-9_]/g, '_') || `P${i + 1}`
    if (/^[0-9]/.test(base)) base = `P${base}`
    const k = (seen.get(base) ?? 0) + 1
    seen.set(base, k)
    out[`pin${i + 1}`] = k === 1 ? base : `${base}_${k}`
  })
  return out
}

const input = await read()
const t0 = Date.now()
const W = input.width, H = input.height
const kids = []
for (const p of input.parts) {
  const common = { key: p.ref, name: p.ref, pcbX: `${(p.x - W / 2).toFixed(3)}mm`, pcbY: `${(p.y - H / 2).toFixed(3)}mm`, pcbRotation: p.rotation }
  // Real footprints come from the generator and are wired by pad number; anything it does not know gets approximate pads.
  const real = p.builtin && p.pins.every((x) => /^\d+$/.test(x.number)) && Math.max(...p.pins.map((x) => Number(x.number))) <= padCount(p.footprint)
  kids.push(h('chip', { ...common, footprint: real ? p.footprint : customFootprint(p), pinLabels: real ? labelsByNumber(p) : labels(p), manufacturerPartNumber: p.mpn }))
}
for (const [i, hole] of input.holes.entries())
  kids.push(h('hole', { key: `hole${i}`, diameter: `${hole.d}mm`, pcbX: `${hole.x - W / 2}mm`, pcbY: `${hole.y - H / 2}mm` }))
const netNames = new Set()
for (const p of input.parts)
  p.pins.forEach((pin, i) => {
    if (!pin.net) return
    netNames.add(pin.net)
    const real = p.builtin && p.pins.every((x) => /^\d+$/.test(x.number)) && Math.max(...p.pins.map((x) => Number(x.number))) <= padCount(p.footprint)
    kids.push(h('trace', { key: `${p.ref}-${i}`, from: `.${p.ref} > .pin${real ? pin.number : i + 1}`, to: `net.${netId(pin.net)}` }))
  })

const circuit = new RootCircuit()
circuit.add(h('board', { width: `${W}mm`, height: `${H}mm`, routingDisabled: !input.route, ...(input.routeRemaining ? { routeRemaining: true } : {}) }, ...kids))
await circuit.renderUntilSettled()
const cj = circuit.getCircuitJson()

const stats = {}
for (const e of cj) stats[e.type] = (stats[e.type] ?? 0) + 1
const errors = cj.filter((e) => /error/.test(e.type)).map((e) => `${e.type}: ${e.message ?? ''}`.slice(0, 300))
const warnings = cj.filter((e) => /warning/.test(e.type) && !/missing_manufacturer|unnamed_trace|missing_sheet/.test(e.type)).map((e) => `${e.type}: ${e.message ?? ''}`.slice(0, 200))

const gerbers = stringifyGerberCommandLayers(convertSoupToGerberCommands(cj))
const drill = stringifyExcellonDrill(convertSoupToExcellonDrillCommands({ circuitJson: cj, is_plated: true }))
const names = new Map(cj.filter((e) => e.type === 'source_component').map((e) => [e.source_component_id, e.name]))
const pick_place = cj.filter((e) => e.type === 'pcb_component').map((e) => ({
  ref: names.get(e.source_component_id), x: +(e.center.x + W / 2).toFixed(3), y: +(e.center.y + H / 2).toFixed(3), rotation: e.rotation ?? 0, layer: e.layer ?? 'top',
}))

// Copper for the drawings, in board coordinates (origin bottom-left, mm, 2 decimals):
// tracks per layer (0 top, 1 bottom) as flat point lists, vias, SMD pads and plated holes.
const r2 = (v) => Math.round(v * 100) / 100
const bx = (x) => r2(x + W / 2), byy = (y) => r2(y + H / 2)
const layerOf = (l) => (l === 'bottom' ? 1 : 0)
const copper = { tracks: [], vias: [], pads: [], holes: [] }
for (const e of cj) {
  if (e.type === 'pcb_trace') {
    let cur = null
    for (const pt of e.route ?? []) {
      if (pt.route_type !== 'wire') { if (cur && cur.p.length >= 4) copper.tracks.push(cur); cur = null; continue }
      const l = layerOf(pt.layer)
      if (!cur || cur.l !== l) {
        if (cur && cur.p.length >= 4) copper.tracks.push(cur)
        cur = { l, w: r2(pt.width ?? 0.15), p: cur ? [cur.p.at(-2), cur.p.at(-1)] : [] }
      }
      cur.p.push(bx(pt.x), byy(pt.y))
    }
    if (cur && cur.p.length >= 4) copper.tracks.push(cur)
  } else if (e.type === 'pcb_via') {
    copper.vias.push([bx(e.x), byy(e.y), r2(e.outer_diameter ?? 0.6)])
  } else if (e.type === 'pcb_smtpad') {
    const round = e.shape === 'circle'
    const w = round ? 2 * e.radius : e.width, hh = round ? 2 * e.radius : e.height
    if (w && hh) copper.pads.push([bx(e.x), byy(e.y), r2(w), r2(hh), layerOf(e.layer), round || e.shape === 'pill' ? 1 : 0])
  } else if (e.type === 'pcb_plated_hole') {
    const od = e.outer_diameter ?? Math.max(e.outer_width ?? 0, e.outer_height ?? 0)
    const id = e.hole_diameter ?? Math.min(e.hole_width ?? 0, e.hole_height ?? 0)
    if (od) copper.holes.push([bx(e.x), byy(e.y), r2(od), r2(id || od * 0.5)])
  }
}

process.stdout.write(JSON.stringify({
  copper,
  ok: true,
  ms: Date.now() - t0,
  stats,
  errors,
  warnings: [...new Set(warnings)].slice(0, 40),
  nets: netNames.size,
  routed: { traces: stats.pcb_trace ?? 0, connections: input.parts.reduce((s, p) => s + p.pins.filter((x) => x.net).length, 0) },
  pcb_svg: convertCircuitJsonToPcbSvg(cj),
  schematic_svg: convertCircuitJsonToSchematicSvg(cj),
  gerbers,
  drill,
  pick_place,
}))
