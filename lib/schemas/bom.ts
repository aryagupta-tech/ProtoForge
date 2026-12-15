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
})
export type Bom = z.infer<typeof Bom>
