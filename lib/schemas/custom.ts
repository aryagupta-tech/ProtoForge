import { z } from 'zod'

/** Case filament colours offered in the UI (name -> sRGB hex used by the 3D view and the README). */
export const FILAMENTS = {
  black: '#1d1d1f', white: '#ecebe6', grey: '#8a8b8f', red: '#c8312b', orange: '#e8662a', yellow: '#e8c23a',
  green: '#2f8f4e', blue: '#2a5bbf', purple: '#6c4bb5', clear: '#cfd8dc',
} as const
export type Filament = keyof typeof FILAMENTS

/** Solder-mask colours most budget fabs offer. */
export const MASKS = {
  green: '#1f5f3a', black: '#151515', blue: '#1d3f8a', red: '#8f1f1f', white: '#e9e7e1', purple: '#4b2a7a', yellow: '#b49a1d',
} as const
export type Mask = keyof typeof MASKS

/**
 * Everything a person can change after the model's first design. Applied after the model
 * stages, so changing a colour or a threshold never re-asks the model or reshuffles parts.
 */
export const Customization = z.object({
  /** Part role -> catalog id to use instead, or null to leave that part out. */
  parts: z.record(z.string(), z.string().nullable()).default({}),
  /** Spec parameter key -> new value (thresholds, intervals). */
  parameters: z.record(z.string(), z.number()).default({}),
  enclosure: z.object({
    color: z.enum(Object.keys(FILAMENTS) as [Filament, ...Filament[]]),
    wall: z.number().min(1.2).max(4),
    corner_radius: z.number().min(0.5).max(8),
    fit: z.enum(['tight', 'standard', 'loose']),
    boss_style: z.enum(['heat_set_insert', 'self_tap']),
    shape: z.enum(['box', 'rounded', 'mouse']),
    mount: z.enum(['none', 'wall', 'strap']),
  }).partial().default({}),
  board: z.object({
    mask: z.enum(Object.keys(MASKS) as [Mask, ...Mask[]]),
    thickness: z.union([z.literal(0.8), z.literal(1.0), z.literal(1.2), z.literal(1.6)]),
  }).partial().default({}),
})
export type Customization = z.infer<typeof Customization>
