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
  /** keyboard / mouse / generic: how the case should be shaped around the board. */
  layout: z.enum(['keyboard', 'mouse', 'generic']).optional(),
  edge_features: z.array(
    z.object({
      ref: z.string(),
      kind: z.enum(['usb_c', 'header', 'display_window', 'vent', 'buzzer', 'button', 'led', 'optical', 'pir', 'cable', 'wheel', 'lens_bottom', 'key', 'stick', 'ir', 'speaker', 'card', 'knob', 'side_button', 'click']),
      edge: z.enum(['left', 'right', 'top', 'bottom', 'face']),
      center: Vec2,
      opening: z.object({ w: z.number().positive(), h: z.number().positive() }),
      z_center: z.number(),
      /** Keyboard keys: key width in u (stabilizers from 2u) and the legend. */
      key_u: z.number().optional(),
      label: z.string().optional(),
    }),
  ),
})
export type BoardGeometry = z.infer<typeof BoardGeometry>

/** Routed copper for the drawings (board coordinates, mm): tracks per layer (0 top, 1 bottom) as flat
 *  [x0, y0, x1, y1, ...] lists, vias [x, y, d], SMD pads [x, y, w, h, layer, round], plated holes [x, y, outer, drill]. */
export interface Copper {
  tracks: { l: 0 | 1; w: number; p: number[] }[]
  vias: [number, number, number][]
  pads: [number, number, number, number, 0 | 1, 0 | 1][]
  holes: [number, number, number, number][]
}
