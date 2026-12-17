import { z } from 'zod'
import { Vec2 } from './common'

/**
 * Stage 4 output consumed by the enclosure stage. Units mm, origin at the
 * board's bottom-left corner, +z up from the top copper surface.
 */
export const BoardGeometry = z.object({
  outline: z.object({ width: z.number().positive(), height: z.number().positive() }),
  thickness: z.number().positive(),
  mounting_holes: z.array(z.object({ center: Vec2, diameter: z.number().positive() })),
  components: z.array(
    z.object({
      ref: z.string(),
      center: Vec2,
      size: z.object({ w: z.number(), h: z.number() }),
      height: z.number().nonnegative(),
      side: z.enum(['top', 'bottom']),
    }),
  ),
  edge_features: z.array(
    z.object({
      ref: z.string(),
      kind: z.enum(['usb_c', 'header', 'display_window', 'vent', 'buzzer', 'button', 'led', 'optical', 'pir', 'cable', 'wheel', 'lens_bottom', 'key', 'stick', 'ir', 'speaker', 'card', 'knob']),
      edge: z.enum(['left', 'right', 'top', 'bottom', 'face']),
      center: Vec2,
      opening: z.object({ w: z.number().positive(), h: z.number().positive() }),
      z_center: z.number(),
    }),
  ),
})
export type BoardGeometry = z.infer<typeof BoardGeometry>
