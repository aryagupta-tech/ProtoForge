import { getPart } from '@/lib/catalog'
import type { Bom, PartSelection } from '@/lib/schemas'
import type { Stage } from '../types'

export interface BomInput { selection: PartSelection; board: { width: number; height: number }; volume_cm3: number; build_qty: number }

function unitAt(breaks: { qty: number; unit_usd: number }[], qty: number) {
  return [...breaks].sort((a, b) => a.qty - b.qty).filter((b) => b.qty <= qty).pop()?.unit_usd ?? breaks[0].unit_usd
}

export const bomStage: Stage<BomInput, Bom> = {
  id: 'bom',
  version: 2,
  async run({ selection, board, volume_cm3, build_qty }, ctx) {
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
    ]
    ctx.log(`${lines.length} BOM lines, parts $${parts_total} for ${build_qty} unit${build_qty === 1 ? '' : 's'}`)
    return {
      artifact: {
        build_qty, lines, parts_total_usd: parts_total, estimates,
        grand_total_usd: +(parts_total + estimates.reduce((s, e) => s + e.usd, 0)).toFixed(2),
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
