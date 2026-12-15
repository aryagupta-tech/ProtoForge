import { z } from 'zod'
import { Vec2 } from './common'

/** Parameters the enclosure generator renders from (Stage 5). */
export const EnclosureParams = z.object({
  wall: z.number().positive(),
  floor: z.number().positive(),
  clearance: z.number().nonnegative(),
  cutout_tolerance: z.number().nonnegative(),
  lid_style: z.enum(['snap_fit', 'screw']),
  boss_style: z.enum(['self_tap', 'heat_set_insert']),
  label: z.string().max(24),
})
export type EnclosureParams = z.infer<typeof EnclosureParams>

export const Enclosure = z.object({
  params: EnclosureParams,
  outer: z.object({ l: z.number(), w: z.number(), h: z.number() }),
  inner: z.object({ l: z.number(), w: z.number(), h: z.number() }),
  bosses: z.array(z.object({ center: Vec2, outer_d: z.number(), hole_d: z.number(), height: z.number() })),
  cutouts: z.array(
    z.object({
      for_ref: z.string(),
      kind: z.string(),
      face: z.string(),
      center: Vec2,
      size: z.object({ w: z.number(), h: z.number() }),
      label: z.string().nullable(),
    }),
  ),
  files: z.object({ base_stl: z.string(), lid_stl: z.string() }),
})
export type Enclosure = z.infer<typeof Enclosure>
