import { z } from 'zod'

/** Case filament colours offered in the UI (name -> sRGB hex used by the 3D view and the README). */
export const FILAMENTS = {
  black: '#1d1d1f', white: '#ecebe6', grey: '#8a8b8f', red: '#c8312b', orange: '#e8662a', yellow: '#e8c23a',
  green: '#2f8f4e', blue: '#2a5bbf', purple: '#6c4bb5', clear: '#cfd8dc',
} as const
export type Filament = keyof typeof FILAMENTS

/** Case shapes: a box, a rounded box, and soft convex shells (an AirTag-like puck, a pebble, a pill). */
export const CASE_SHAPES = ['box', 'rounded', 'pebble', 'puck', 'capsule', 'mouse'] as const
export type CaseShape = (typeof CASE_SHAPES)[number]

/** Two- and three-colour gradient filaments (printed by colour changes at layer heights, or a gradient spool). */
export const GRADIENTS = {
  sunset: 'grad:#ff5f6d>#ffc371', ocean: 'grad:#1a2a6c>#2193b0>#6dd5ed', aurora: 'grad:#0b8793>#360033',
  ember: 'grad:#1d1d1f>#e8662a', mint: 'grad:#d4fc79>#96e6a1', candy: 'grad:#f7797d>#c471ed>#12c2e9',
  rainbow: 'grad:#ff3c3c>#ffd23c>#3cdc78>#3c8cff>#a03cff', graphite: 'grad:#434343>#000000',
} as const
const HEX = /^#[0-9a-f]{6}$/i
const GRAD = /^grad:#[0-9a-f]{6}(>#[0-9a-f]{6}){1,4}$/i
/** A case colour is a filament name, any hex colour, or a gradient "grad:#from>#to". */
export const isCaseColor = (v: string) => Object.hasOwn(FILAMENTS, v) || HEX.test(v) || GRAD.test(v)
/** The colour stops of a case colour (one for a solid colour), as hex. */
export function caseStops(v: string | null | undefined): string[] {
  if (!v) return [FILAMENTS.black]
  if (Object.hasOwn(FILAMENTS, v)) return [FILAMENTS[v as Filament]]
  if (HEX.test(v)) return [v.toLowerCase()]
  if (GRAD.test(v)) return v.slice(5).split('>').map((s) => s.toLowerCase())
  return [FILAMENTS.black]
}
/** Human name for a case colour: "black", "#3a7bd5", "sunset gradient (#ff5f6d to #ffc371)". */
export function caseColorName(v: string | null | undefined): string {
  if (!v) return 'black'
  if (Object.hasOwn(FILAMENTS, v)) return v
  const preset = Object.entries(GRADIENTS).find(([, g]) => g === v)?.[0]
  const stops = caseStops(v)
  if (stops.length === 1) return stops[0]
  return `${preset ? `${preset} ` : ''}gradient (${stops.join(' to ')})`
}
/** The case shape a product of this kind gets unless the user picks another. */
export function shapeFor(form: string): { shape: CaseShape; mount: 'none' | 'wall' | 'strap' } {
  if (form === 'mouse') return { shape: 'mouse', mount: 'none' }
  if (form === 'tag') return { shape: 'puck', mount: 'none' }
  if (form === 'handheld') return { shape: 'pebble', mount: 'none' }
  if (form === 'remote') return { shape: 'capsule', mount: 'none' }
  if (form === 'wearable') return { shape: 'pebble', mount: 'strap' }
  if (form === 'wall_mount') return { shape: 'rounded', mount: 'wall' }
  if (form === 'keypad') return { shape: 'box', mount: 'none' }
  return { shape: 'rounded', mount: 'none' }
}

export const FINISHES = ['matte', 'silk', 'gloss'] as const
export type Finish = (typeof FINISHES)[number]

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
    color: z.string().refine(isCaseColor, 'a filament name, a hex colour or a gradient'),
    finish: z.enum(FINISHES),
    wall: z.number().min(1.2).max(4),
    corner_radius: z.number().min(0.5).max(8),
    fit: z.enum(['tight', 'standard', 'loose']),
    boss_style: z.enum(['heat_set_insert', 'self_tap']),
    shape: z.enum(CASE_SHAPES),
    mount: z.enum(['none', 'wall', 'strap']),
  }).partial().default({}),
  board: z.object({
    mask: z.enum(Object.keys(MASKS) as [Mask, ...Mask[]]),
    thickness: z.union([z.literal(0.8), z.literal(1.0), z.literal(1.2), z.literal(1.6)]),
  }).partial().default({}),
})
export type Customization = z.infer<typeof Customization>
