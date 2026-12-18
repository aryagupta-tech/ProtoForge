import { getPart } from '@/lib/catalog'
import type { Bom, BoardGeometry, PartSelection } from '@/lib/schemas'
import type { Stage } from '../types'

export interface BomInput {
  selection: PartSelection; board: { width: number; height: number }; volume_cm3: number; build_qty: number
  /** Finished sub-assemblies bought separately (not priced: they vary too much by model). */
  bought?: { name: string; purpose: string; why_bought: string }[]
  /** What the board carries that needs off-the-shelf hardware (keys, a mouse shell). */
  features?: { layout: BoardGeometry['layout']; keys: number[]; screws: number }
}

const BASIS = 'typical retail price, estimate; 2026-12-18'
/** Hardware every unit needs besides the board and the printed case. */
export function assemblyExtras(f: NonNullable<BomInput['features']>) {
  const out: { item: string; qty: number; unit_usd: number; basis: string }[] = []
  if (f.keys.length) {
    out.push({ item: `MX keycap set covering ${f.keys.length} keys`, qty: 1, unit_usd: f.keys.length > 24 ? 24 : 9, basis: BASIS })
    const long = f.keys.filter((u) => u >= 2)
    if (long.length) out.push({ item: `Plate-mount stabilizer (${long.map((u) => `${u}u`).join(', ')})`, qty: long.length, unit_usd: 1.2, basis: BASIS })
    out.push({ item: 'Rubber feet, 10 mm (two tall ones at the back)', qty: 4, unit_usd: 0.15, basis: BASIS })
  }
  if (f.layout === 'mouse') out.push({ item: 'PTFE mouse feet, 8 mm round', qty: 4, unit_usd: 0.4, basis: BASIS })
  if (f.screws) out.push({ item: 'M3 heat-set insert + M3 x 6 screw', qty: f.screws, unit_usd: 0.12, basis: BASIS })
  return out
}

function unitAt(breaks: { qty: number; unit_usd: number }[], qty: number) {
  return [...breaks].sort((a, b) => a.qty - b.qty).filter((b) => b.qty <= qty).pop()?.unit_usd ?? breaks[0].unit_usd
}

export const bomStage: Stage<BomInput, Bom> = {
  id: 'bom',
  version: 4,
  async run({ selection, board, volume_cm3, build_qty, bought = [], features }, ctx) {
    const extras = features ? assemblyExtras(features) : []
    const extrasUnit = extras.reduce((s, e) => s + e.qty * e.unit_usd, 0)
    const groups = new Map<string, string[]>()
    for (const p of selection.parts) groups.set(p.catalog_id, [...(groups.get(p.catalog_id) ?? []), p.ref])
    const lines = [...groups].map(([id, refs]) => {
      const part = getPart(id)
      const qty = refs.length * build_qty
      const unit = unitAt(part.price_usd, qty)
      return {
        refs, catalog_id: id, mpn: part.mpn, manufacturer: part.manufacturer, lcsc: part.lcsc, footprint: part.footprint,
        description: part.description, qty, unit_usd: unit, line_usd: +(unit * qty).toFixed(3),
        price_source: part.price_source, price_date: part.price_date, verified: part.verified,
      }
    }).sort((a, b) => b.line_usd - a.line_usd)
    const parts_total = +lines.reduce((s, l) => s + l.line_usd, 0).toFixed(2)
    const area = board.width * board.height
    const fab = area <= 100 * 100 ? 2 : 2 + Math.ceil((area - 10000) / 2500) * 1.5
    const print = +(volume_cm3 * 0.06 * build_qty).toFixed(2)
    const estimates = [
      { item: `PCB fabrication, 5 boards, ${board.width} x ${board.height} mm, 2 layers`, usd: fab, basis: 'flat estimate for a 2-layer board at a budget fab, before shipping; 2026-12-15' },
      { item: `Enclosure print, ${volume_cm3} cm3 of PLA per unit`, usd: print, basis: '$0.06 per cm3 of filament, estimate; 2026-12-15' },
      ...(extras.length ? [{ item: `Assembly hardware: ${extras.map((e) => e.item.split(',')[0].split(' (')[0]).join(', ')}`, usd: +(extrasUnit * build_qty).toFixed(2), basis: BASIS }] : []),
    ]
    // Volume pricing: parts at their price breaks, boards in one fab order, filament per unit.
    const areaCm2 = (board.width * board.height) / 100
    const fabFor = (n: number) => (n <= 5 ? 2 : n <= 10 ? 5 : Math.max(15, 0.012 * areaCm2 * n + 8))
    const tiers = [1, 10, 100].map((n) => {
      const partsUsd = [...groups].reduce((s, [id, refs]) => s + unitAt(getPart(id).price_usd, refs.length * n) * refs.length * n, 0)
      const pcbUsd = fabFor(n)
      const printUsd = volume_cm3 * 0.06 * n + extrasUnit * n
      const total = partsUsd + pcbUsd + printUsd
      return { qty: n, parts_usd: +partsUsd.toFixed(2), pcb_usd: +pcbUsd.toFixed(2), print_usd: +printUsd.toFixed(2), per_unit_usd: +(total / n).toFixed(2), total_usd: +total.toFixed(2) }
    })
    ctx.log(`${lines.length} BOM lines, parts $${parts_total} for ${build_qty} unit${build_qty === 1 ? '' : 's'}; per unit $${tiers[0].per_unit_usd} (1), $${tiers[1].per_unit_usd} (10), $${tiers[2].per_unit_usd} (100)`)
    if (bought.length) ctx.log(`bought separately: ${bought.map((b) => b.name).join('; ')}`)
    return {
      artifact: {
        build_qty, lines, parts_total_usd: parts_total, estimates,
        grand_total_usd: +(parts_total + estimates.reduce((s, e) => s + e.usd, 0)).toFixed(2),
        tiers, bought, extras,
        note: lines.every((l) => !l.verified) ? 'Every price is a catalog estimate, not a live quote, and every catalog entry still awaits its datasheet and price check.' : 'Every price is a catalog estimate, not a live quote; entries without a datasheet check are listed under Checks.',
      },
      provider: null,
    }
  },
}

/** JLCPCB assembly BOM columns. */
export function bomCsv(b: Bom): string {
  const esc = (s: string) => `"${s.replace(/"/g, '""')}"`
  return ['Comment,Designator,Footprint,LCSC Part #,Quantity,Unit USD,Line USD',
    ...b.lines.map((l) => [esc(l.mpn), esc(l.refs.join(',')), esc(l.footprint), l.lcsc ?? '', l.qty, l.unit_usd, l.line_usd].join(','))].join('\n') + '\n'
}
