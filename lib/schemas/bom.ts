import { z } from 'zod'

export const BomLine = z.object({
  refs: z.array(z.string()),
  catalog_id: z.string(),
  mpn: z.string(),
  manufacturer: z.string(),
  lcsc: z.string().nullable(),
  footprint: z.string(),
  description: z.string(),
  qty: z.number().int().positive(),
  unit_usd: z.number().nonnegative(),
  line_usd: z.number().nonnegative(),
  price_source: z.string(),
  price_date: z.string(),
  verified: z.boolean(),
})
export type BomLine = z.infer<typeof BomLine>

export const Bom = z.object({
  build_qty: z.number().int().positive(),
  lines: z.array(BomLine),
  parts_total_usd: z.number(),
  estimates: z.array(z.object({ item: z.string(), usd: z.number(), basis: z.string() })),
  grand_total_usd: z.number(),
  note: z.string(),
  /** Cost per unit when building 1, 10 or 100 (price breaks, shared board panels, print). */
  tiers: z.array(z.object({ qty: z.number().int(), parts_usd: z.number(), pcb_usd: z.number(), print_usd: z.number(), per_unit_usd: z.number(), total_usd: z.number() })).optional(),
  bought: z.array(z.object({ name: z.string(), purpose: z.string(), why_bought: z.string() })).optional(),
  /** Off-the-shelf hardware the assembly needs besides the board (keycaps, stabilizers, feet, screws). */
  extras: z.array(z.object({ item: z.string(), qty: z.number(), unit_usd: z.number(), basis: z.string() })).optional(),
})
export type Bom = z.infer<typeof Bom>
