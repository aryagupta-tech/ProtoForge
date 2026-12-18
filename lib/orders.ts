/**
 * Manufacturing orders: a customer asks for N units of a finished design to be made and
 * shipped. No payment is taken here: the order is a request with a quote; the maker reviews
 * the design for manufacture and confirms the final price by email before anything is charged.
 */
import { z } from 'zod'
import type { Bom } from '@/lib/schemas'

export const OrderRequest = z.object({
  qty: z.number().int().min(1).max(1000),
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().max(120),
  phone: z.string().trim().max(30).optional().default(''),
  address: z.object({
    line1: z.string().trim().min(3).max(120),
    line2: z.string().trim().max(120).optional().default(''),
    city: z.string().trim().min(2).max(60),
    region: z.string().trim().max(60).optional().default(''),
    postal: z.string().trim().min(2).max(16),
    country: z.string().trim().min(2).max(56),
  }),
  notes: z.string().trim().max(600).optional().default(''),
})
export type OrderRequest = z.infer<typeof OrderRequest>

export interface Quote {
  qty: number
  per_unit_usd: number
  build_usd: number
  assembly_usd: number
  shipping_usd: number
  total_usd: number
  lead_days: [number, number]
  basis: string
}

/** Build cost from the BOM's volume tiers (nearest tier at or below the quantity), plus assembly and shipping. */
export function quote(bom: Bom, qty: number, country: string, parts: number): Quote {
  const tiers = [...(bom.tiers ?? [])].sort((a, b) => a.qty - b.qty)
  const tier = tiers.filter((t) => t.qty <= qty).pop() ?? tiers[0]
  const perUnit = tier ? tier.per_unit_usd : bom.grand_total_usd
  const build = perUnit * qty
  // Machine assembly: a setup fee per order, then a per-part placement cost; hand finishing (case, keycaps, flashing, test) per unit.
  const assembly = 8 + 0.0017 * 2 * parts * qty + 4.5 * qty
  const weightKg = 0.15 * qty
  const domestic = /^(us|usa|united states)$/i.test(country.trim())
  const shipping = (domestic ? 9 : 18) + weightKg * (domestic ? 4 : 9)
  const total = build + assembly + shipping
  const lead: [number, number] = qty <= 10 ? [10, 16] : qty <= 100 ? [14, 21] : [21, 35]
  return {
    qty, per_unit_usd: +(total / qty).toFixed(2), build_usd: +build.toFixed(2), assembly_usd: +assembly.toFixed(2),
    shipping_usd: +shipping.toFixed(2), total_usd: +total.toFixed(2), lead_days: lead,
    basis: 'Estimate from catalog prices and typical fab, assembly and courier rates. The final price is confirmed by email after a design-for-manufacture review, before any payment.',
  }
}

export const ORDER_STEPS = [
  'Design review for manufacture (within 1 business day)',
  'Boards fabricated and parts machine-placed',
  'Case printed, device assembled, firmware flashed',
  'Each unit tested: buttons, USB, sensors, lights',
  'Packed and shipped to your address with tracking',
]
