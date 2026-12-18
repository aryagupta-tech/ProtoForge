/**
 * Chat edits: the model rewrites the current spec for one plain-English change ("add a
 * button", "make it battery powered", "make the case blue"). The edited spec then replaces
 * the first one and the pipeline rebuilds; unchanged stages come straight from the cache.
 */
import { z } from 'zod'
import { generateStructured } from '@/lib/llm'
import { CASE_SHAPES, FILAMENTS, FINISHES, FUNCTION_INFO, MASKS, Spec, isCaseColor, type Customization, type Mask } from '@/lib/schemas'

export const EditLLM = z.object({
  spec: Spec,
  changes: z.array(z.string()).min(1).max(8).describe('each change made, one short sentence each, e.g. "Added a second button"'),
  case_color: z.string().nullable().describe(`only if the user asked for a case colour: a filament name (${Object.keys(FILAMENTS).join(', ')}), any hex colour like "#3a7bd5", or a gradient "grad:#ff5f6d>#ffc371" (2 to 5 hex stops) when they ask for a gradient, fade, ombre or rainbow`),
  case_finish: z.enum(FINISHES).nullable().describe('only if the user asked for a finish: matte, silk (shiny sheen) or gloss'),
  case_shape: z.enum(CASE_SHAPES).nullable().describe('only if the user asked for a case shape: box, rounded, pebble (soft squircle), puck (round disc like an AirTag), capsule (pill)'),
  board_color: z.enum(Object.keys(MASKS) as [Mask, ...Mask[]]).nullable().describe('only if the user asked for a board (solder mask) colour'),
})
export type EditLLM = z.infer<typeof EditLLM>

const SYSTEM = `You edit a hardware device spec to make ONE change the user asks for, and nothing else.

Return the complete updated spec. Keep every field the change does not touch exactly as it was.
- "functions" may only use these ids: ${Object.keys(FUNCTION_INFO).join(', ')}.
- Adding a thing (a button, a screen, a sensor, a light) means adding its function and, when the firmware needs one, a parameter.
- Quantities ("two buttons", "4 keys") go into the function's rationale, e.g. "user asked for 2 buttons".
- "battery powered" or "wireless": power.source "lipo" with a target_runtime_hours default; "wireless" or "Bluetooth" also sets connectivity "ble" (Wi-Fi only if they said Wi-Fi).
- Removing a thing removes its function and its parameters.
- Case colour, finish, case shape and board colour are not spec fields: set case_color, case_finish, case_shape or board_color instead, and leave the spec unchanged for them.
- Never name part numbers.
- "changes": what you changed, one short sentence each, in the user's terms.`

export async function editSpec(current: Spec, message: string, log: (m: string) => void) {
  const r = await generateStructured({
    task: 'edit',
    schema: EditLLM,
    system: SYSTEM,
    user: JSON.stringify({ current_spec: current, requested_change: message }),
    log,
    validate: (d) => {
      const errs: string[] = []
      const ids = d.spec.functions.map((f) => f.id)
      if (new Set(ids).size !== ids.length) errs.push('spec.functions: each id must appear only once')
      if (d.spec.power.source === 'usb_c' && d.spec.power.target_runtime_hours !== null) errs.push('spec.power.target_runtime_hours must be null for usb_c power')
      return errs
    },
  })
  return { ...r.data, provider: `${r.provider}:${r.model}` }
}

/** What changed between two specs, in plain words, for the edit history. */
export function specDiff(a: Spec, b: Spec): string[] {
  const out: string[] = []
  const fa = new Set(a.functions.map((f) => f.id)), fb = new Set(b.functions.map((f) => f.id))
  for (const f of fb) if (!fa.has(f)) out.push(`+ ${f.replace(/_/g, ' ')}`)
  for (const f of fa) if (!fb.has(f)) out.push(`- ${f.replace(/_/g, ' ')}`)
  if (a.power.source !== b.power.source) out.push(`power: ${a.power.source.replace('_', '-')} -> ${b.power.source.replace('_', '-')}`)
  if (a.connectivity !== b.connectivity) out.push(`wireless: ${a.connectivity} -> ${b.connectivity}`)
  if (a.form_factor !== b.form_factor) out.push(`shape: ${a.form_factor} -> ${b.form_factor}`)
  const pa = new Map(a.parameters.map((p) => [p.key, p])), pb = new Map(b.parameters.map((p) => [p.key, p]))
  for (const [k, p] of pb) {
    const old = pa.get(k)
    if (!old) out.push(`+ setting ${k.replace(/_/g, ' ')} = ${p.value} ${p.unit}`)
    else if (old.value !== p.value) out.push(`${k.replace(/_/g, ' ')}: ${old.value} -> ${p.value} ${p.unit}`)
  }
  for (const k of pa.keys()) if (!pb.has(k)) out.push(`- setting ${k.replace(/_/g, ' ')}`)
  return out
}

/** Apply the colour/shape part of an edit to the customization. */
export function customFromEdit(custom: Customization, e: Pick<EditLLM, 'case_color' | 'case_shape' | 'board_color'> & { case_finish?: EditLLM['case_finish'] }): Customization {
  const color = e.case_color && isCaseColor(e.case_color) ? e.case_color : null
  return {
    ...custom,
    enclosure: { ...custom.enclosure, ...(color ? { color } : {}), ...(e.case_finish ? { finish: e.case_finish } : {}), ...(e.case_shape ? { shape: e.case_shape } : {}) },
    board: { ...custom.board, ...(e.board_color ? { mask: e.board_color } : {}) },
  }
}
