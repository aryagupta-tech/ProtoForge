import { z } from 'zod'
import { Vec2 } from './common'
import { CASE_SHAPES, FINISHES } from './custom'

/** Parameters the enclosure generator renders from (Stage 5). */
export const EnclosureParams = z.object({
  profile: z.enum(['air', 'weather', 'plant', 'lamp', 'range', 'controls', 'tracker', 'alarm', 'instrument']).optional(),
  wall: z.number().positive(),
  floor: z.number().positive(),
  clearance: z.number().nonnegative(),
  cutout_tolerance: z.number().nonnegative(),
  lid_style: z.enum(['snap_fit', 'screw']),
  boss_style: z.enum(['self_tap', 'heat_set_insert']),
  label: z.string().max(24),
  corner_radius: z.number().default(3),
  fit: z.enum(['tight', 'standard', 'loose']).default('standard'),
  color: z.string().default('black'),
  shape: z.enum(CASE_SHAPES).default('box'),
  finish: z.enum(FINISHES).default('matte'),
  mount: z.enum(['none', 'wall', 'strap']).default('none'),
})
export type EnclosureParams = z.infer<typeof EnclosureParams>

export const Enclosure = z.object({
  params: EnclosureParams,
  origin_x: z.number().optional(),
  trim: z.object({ z: z.number(), thickness: z.number(), color: z.string() }).optional(),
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
  /** parts_stl: small printed parts (button caps, thumb buttons, a scroll wheel), laid flat for printing. */
  files: z.object({ base_stl: z.string(), lid_stl: z.string(), parts_stl: z.string().optional(), trim_stl: z.string().optional() }),
  /** Where each printed part sits in the assembled device (for the 3D view), mm in case coordinates. */
  printed: z.array(z.object({
    kind: z.enum(['button_cap', 'side_cap', 'wheel']), ref: z.string(),
    x: z.number(), y: z.number(), z: z.number(), d: z.number(), h: z.number(), w: z.number().optional(),
  })).optional(),
  /** Lid (or switch plate) thickness, mm. */
  lid_t: z.number().optional(),
  /** Where the board's bottom-left corner sits inside the base (mm; z = board bottom surface). */
  board_offset: z.object({ x: z.number(), y: z.number(), z: z.number() }),
  lid_z: z.number(),
  off_board: z.array(z.object({ ref: z.string(), l: z.number(), w: z.number(), h: z.number(), x: z.number(), y: z.number(), z: z.number(), feature: z.string().nullable().optional() })),
  fit: z.array(z.object({ id: z.string(), passed: z.boolean(), message: z.string(), measured: z.number().nullable() })),
  triangles: z.object({ base: z.number(), lid: z.number() }),
  volume_cm3: z.number(),
})
export type Enclosure = z.infer<typeof Enclosure>
