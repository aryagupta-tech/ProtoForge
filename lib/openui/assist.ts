/**
 * The design assistant's generative UI, built on OpenUI (openui.com).
 *
 * The model answers in OpenUI Lang, a compact line-based language, using only the
 * components below. The browser renders that answer with @openuidev/react-lang's
 * <Renderer> as live controls: each control applies one real change to the design
 * (swap a part, change the case, set a parameter, edit the spec) and the build reruns.
 *
 * This file holds the component schemas and the prompt; it has no JSX, so the API
 * server (which builds the prompt and checks answers) and the browser (which renders)
 * share it. The browser passes the real React renderers to `assistLibrary`.
 */
import { createParser } from '@openuidev/lang-core'
import { createLibrary, defineComponent, type ComponentRenderer } from '@openuidev/react-lang'
import { z } from 'zod'
import type { Bom } from '../schemas/bom'
import type { CheckResult } from '../schemas/checks'
import { CASE_SHAPES, FILAMENTS, FINISHES, GRADIENTS, MASKS, caseColorName, type Customization } from '../schemas/custom'
import type { PartSelection } from '../schemas/parts'
import type { Spec } from '../schemas/spec'

export const ASSIST_ROOT = 'Answer'

/** Custom action types the rendered controls send back to the page. */
export type AssistAction =
  | { type: 'pf_part'; params: { role: string; id: string | null } }
  | { type: 'pf_shape'; params: { shape: (typeof CASE_SHAPES)[number] } }
  | { type: 'pf_color'; params: { color: string } }
  | { type: 'pf_finish'; params: { finish: (typeof FINISHES)[number] } }
  | { type: 'pf_mask'; params: { mask: keyof typeof MASKS } }
  | { type: 'pf_param'; params: { key: string; value: number } }
  | { type: 'pf_edit'; params: { instruction: string } }

const why = z.string().optional().describe('one short reason, under 90 characters')
const SHAPES = CASE_SHAPES.filter((s) => s !== 'mouse') as [string, ...string[]]
const MASK_NAMES = Object.keys(MASKS) as [string, ...string[]]
/** Products whose case shape is set by what they are (a keyboard, a mouse). */
export const fixedShape = (form: string) => form === 'keypad' || form === 'mouse'

export const PROPS = {
  Text: z.object({ text: z.string() }),
  Warning: z.object({ text: z.string() }),
  Stat: z.object({ label: z.string(), value: z.string() }),
  PartSwap: z.object({ role: z.string().describe('a role from PARTS, exactly'), partId: z.string().describe('an id from that role\'s choices, or "none" to leave a removable part out'), why }),
  ShapePick: z.object({ shape: z.enum(SHAPES), why }),
  ColorPick: z.object({ color: z.string().describe('a filament name, "#rrggbb", or a gradient "grad:#rrggbb>#rrggbb" (2-5 stops)'), why }),
  FinishPick: z.object({ finish: z.enum(FINISHES), why }),
  MaskPick: z.object({ mask: z.enum(MASK_NAMES), why }),
  ParamSet: z.object({ key: z.string().describe('a key from PARAMETERS, exactly'), value: z.number(), why }),
  EditButton: z.object({ label: z.string().describe('button text, 2-5 words'), instruction: z.string().describe('the plain-English change, e.g. "add a buzzer"') }),
}
export type AssistName = keyof typeof PROPS | 'Stats' | 'Section' | typeof ASSIST_ROOT
type Renderers = Partial<Record<AssistName, ComponentRenderer<any>>>

const DESCRIBE: Record<keyof typeof PROPS, string> = {
  Text: 'A short paragraph of plain prose.',
  Warning: 'A problem the person should know about (a failed check, a trade-off).',
  Stat: 'One number with a label, e.g. Stat("Per unit", "$12.40"). Only use numbers given in the context.',
  PartSwap: 'A button that swaps the part doing one job for another catalog part. The UI shows the real part number and price.',
  ShapePick: 'A button that changes the case shape.',
  ColorPick: 'A button that changes the case colour (solid or gradient).',
  FinishPick: 'A button that changes the case surface finish.',
  MaskPick: 'A button that changes the circuit board colour.',
  ParamSet: 'A button that sets one firmware parameter to a new value.',
  EditButton: 'A button that asks for a bigger design change in words (adds or removes features); the whole design rebuilds.',
}

const OPTIONS = ['PartSwap', 'ShapePick', 'ColorPick', 'FinishPick', 'MaskPick', 'ParamSet', 'EditButton'] as const

/** Build the component library. The server passes no renderers (it only needs the prompt and parser). */
export function assistLibrary(r: Renderers = {}) {
  const none: ComponentRenderer<any> = () => null
  const def = <N extends keyof typeof PROPS>(name: N) => defineComponent({ name, props: PROPS[name], description: DESCRIBE[name], component: r[name] ?? none })
  const c = Object.fromEntries((Object.keys(PROPS) as (keyof typeof PROPS)[]).map((n) => [n, def(n)])) as { [K in keyof typeof PROPS]: ReturnType<typeof def<K>> }
  const option = z.union(OPTIONS.map((n) => c[n].ref) as [any, any, ...any[]])
  const Stats = defineComponent({ name: 'Stats', props: z.object({ items: z.array(c.Stat.ref) }), description: 'A row of 2-4 Stat numbers.', component: r.Stats ?? none })
  const Section = defineComponent({
    name: 'Section', props: z.object({ title: z.string(), items: z.array(option) }),
    description: 'A titled group of 1-6 option buttons, e.g. Section("Cheaper parts", [s1, s2]).', component: r.Section ?? none,
  })
  const Answer = defineComponent({
    name: ASSIST_ROOT,
    props: z.object({ title: z.string().describe('3-7 words'), children: z.array(z.union([c.Text.ref, c.Warning.ref, Stats.ref, Section.ref, ...OPTIONS.map((n) => c[n].ref)] as [any, any, ...any[]])) }),
    description: 'The whole answer: a title and its blocks, top to bottom.', component: r[ASSIST_ROOT] ?? none,
  })
  return createLibrary({
    components: [...Object.values(c), Stats, Section, Answer], root: ASSIST_ROOT,
    componentGroups: [
      { name: 'Layout', components: [ASSIST_ROOT, 'Section', 'Stats'] },
      { name: 'Content', components: ['Text', 'Warning', 'Stat'] },
      { name: 'Design controls', components: [...OPTIONS], notes: ['Every control applies a real change and rebuilds the design. Only offer values listed in the context.'] },
    ],
  })
}

/** Everything the model may offer, from the built design. */
export interface AssistInput {
  spec: Spec
  parts: PartSelection | null
  custom: Customization
  bom: Bom | null
  checks: CheckResult[] | null
  board: { width: number; height: number } | null
  caseSize: { l: number; w: number; h: number } | null
  shape: string
}

const usd = (n: number) => `$${n.toFixed(2)}`

/** A compact, factual description of the design for the prompt. */
export function assistContext(i: AssistInput): string {
  const L: string[] = []
  const s = i.spec
  L.push(`DEVICE: ${s.name} (${s.form_factor}). ${s.summary}`)
  L.push(`Power ${s.power.source}${s.power.target_runtime_hours ? `, target ${s.power.target_runtime_hours} h` : ''}; connectivity ${s.connectivity}; functions: ${s.functions.map((f) => f.id).join(', ')}.`)
  if (s.constraints.cost_ceiling_usd) L.push(`Cost ceiling ${usd(s.constraints.cost_ceiling_usd)}.`)
  const unit = i.bom?.tiers?.find((t) => t.qty === 1)?.per_unit_usd ?? i.bom?.grand_total_usd
  if (i.bom) L.push(`COST: parts ${usd(i.bom.parts_total_usd)}; one unit all-in ${usd(unit ?? 0)}${i.bom.tiers?.find((t) => t.qty === 100) ? `; at 100 units ${usd(i.bom.tiers.find((t) => t.qty === 100)!.per_unit_usd)} each` : ''}.`)
  if (i.board) L.push(`BOARD: ${i.board.width} x ${i.board.height} mm.`)
  if (i.caseSize) L.push(`CASE: ${i.caseSize.l.toFixed(0)} x ${i.caseSize.w.toFixed(0)} x ${i.caseSize.h.toFixed(0)} mm, shape ${i.shape}, colour ${caseColorName(i.custom.enclosure.color ?? 'black')}, finish ${i.custom.enclosure.finish ?? 'matte'}, board colour ${i.custom.board.mask ?? 'green'}.`)
  if (i.parts?.options?.length) {
    L.push('PARTS (role: current part, then choices as id = part number @ unit price):')
    for (const o of i.parts.options) {
      const cur = o.choices.find((c) => c.id === o.current)
      const alts = o.choices.filter((c) => c.id !== o.current).slice(0, 8)
      L.push(`- "${o.role}": ${cur ? `${cur.id} = ${cur.mpn} @ ${usd(cur.unit_usd)}` : 'left out'}${o.removable ? ' (removable: partId "none")' : ''}`)
      if (alts.length) L.push(`  choices: ${alts.map((c) => `${c.id} = ${c.mpn} @ ${usd(c.unit_usd)}`).join('; ')}`)
    }
  }
  if (s.parameters.length) L.push(`PARAMETERS: ${s.parameters.map((p) => `${p.key} = ${p.value} ${p.unit}`).join('; ')}.`)
  const bad = (i.checks ?? []).filter((c) => !c.passed && c.severity !== 'info').slice(0, 6)
  if (bad.length) L.push(`OPEN CHECKS: ${bad.map((c) => `[${c.severity}] ${c.message}`).join(' | ')}`)
  L.push(`CASE SHAPES: ${fixedShape(s.form_factor) ? `fixed for a ${s.form_factor} (never use ShapePick)` : SHAPES.join(', ')}. FINISHES: ${FINISHES.join(', ')}. FILAMENTS: ${Object.keys(FILAMENTS).join(', ')}. GRADIENTS: ${Object.entries(GRADIENTS).map(([k, v]) => `${k} = ${v}`).join('; ')}. BOARD COLOURS: ${MASK_NAMES.join(', ')}.`)
  return L.join('\n')
}

const EXAMPLES = [
  `root = Answer("Three ways to cut cost", [intro, cost, sec, note])
intro = Text("The microcontroller is the biggest line. These swaps keep every feature.")
cost = Stats([Stat("Per unit now", "$14.20"), Stat("Parts", "$6.85")])
sec = Section("Cheaper parts", [a, b])
a = PartSwap("mcu", "esp32_c3_mini_1", "Same Wi-Fi and BLE, $0.60 less")
b = PartSwap("indicate_status", "none", "Drop the status LED")
note = Warning("Swapping the MCU rewrites the firmware pin map; the build redoes it for you.")`,
  `root = Answer("Make it look sleeker", [t, looks])
t = Text("A pebble shape with a gradient reads far less boxy.")
looks = Section("Looks", [s, c1, c2, f])
s = ShapePick("pebble", "Soft domed top, no hard corners")
c1 = ColorPick("grad:#1a2a6c>#2193b0>#6dd5ed", "Ocean gradient")
c2 = ColorPick("white")
f = FinishPick("silk", "Satin sheen hides layer lines")`,
]

/** The system prompt: OpenUI's generated language spec plus ProtoForge's rules. */
export function assistPrompt(lib = assistLibrary()): string {
  return lib.prompt({
    preamble: 'You are the design assistant inside ProtoForge, which turns a plain-English request into a buildable hardware device (circuit board, parts, case, firmware). The person is looking at their built design and asks a question or wants a change. Answer ONLY in OpenUI Lang using the components below: explain briefly, then give buttons that make real changes. Never write prose outside the program, and never use markdown fences.',
    examples: EXAMPLES,
    additionalRules: [
      'Use ONLY roles, part ids, parameter keys, shapes, finishes, colours and board colours that appear in the context. Never invent part ids or prices.',
      'Prices and sizes in Text or Stat must come from the context. The UI shows each PartSwap\'s real part number and price itself.',
      'Offer 2-8 controls, the most useful first. Group related controls in a Section.',
      'For features the context cannot change with a control (add Bluetooth, add a buzzer, make it battery powered, more buttons), use EditButton with a clear instruction.',
      'If the question is only informational, answer with Text and Stats and at most 3 controls.',
      'Keep every Text under 220 characters. The title is 3-7 words.',
    ],
  })
}

const parser = (() => {
  let p: ReturnType<typeof createParser> | null = null
  return () => (p ??= createParser(assistLibrary().toJSONSchema(), ASSIST_ROOT))
})()

/** Parse an answer; ok when it has a root and no unknown components or missing props. */
export function checkAnswer(text: string): { ok: boolean; errors: string[]; blocks: number } {
  const r = parser().parse(stripFences(text))
  const errors = r.meta.errors.map((e) => e.message)
  if (!r.root) errors.unshift('no `root = Answer(...)` statement')
  // A cut-off answer still parses (missing references are dropped), so reject it here.
  if (r.meta.incomplete) errors.push('the answer was cut off mid-statement')
  if (r.meta.unresolved.length) errors.push(`undefined names: ${r.meta.unresolved.join(', ')}`)
  const blocks = Array.isArray((r.root?.props as { children?: unknown[] })?.children) ? (r.root!.props as { children: unknown[] }).children.length : 0
  if (r.root && !blocks) errors.push('the answer has no blocks')
  return { ok: !errors.length, errors, blocks }
}

/** Models sometimes wrap code in fences: drop them. */
export function stripFences(text: string): string {
  return text.replace(/^\s*```[a-z-]*\s*\n?/i, '').replace(/\n?```\s*$/, '')
}

const q = (s: string) => JSON.stringify(s)

/** A rule-based answer for when no model is reachable: real options from the design, no invention. */
export function fallbackAnswer(i: AssistInput, message: string): string {
  const m = message.toLowerCase()
  const lines: string[] = []
  const blocks: string[] = []
  const add = (name: string, expr: string) => { lines.push(`${name} = ${expr}`); blocks.push(name) }
  const unit = i.bom?.tiers?.find((t) => t.qty === 1)?.per_unit_usd ?? i.bom?.grand_total_usd
  add('intro', `Text(${q('The assistant model is offline, so here are the changes this design supports right now.')})`)
  if (i.bom) add('cost', `Stats([Stat("Per unit", ${q(usd(unit ?? 0))}), Stat("Parts", ${q(usd(i.bom.parts_total_usd))})])`)
  const swaps: string[] = []
  for (const o of i.parts?.options ?? []) {
    const cur = o.choices.find((c) => c.id === o.current)
    if (!cur) continue
    const cheaper = o.choices.filter((c) => c.id !== o.current && c.unit_usd < cur.unit_usd).sort((a, b) => a.unit_usd - b.unit_usd)[0]
    if (cheaper) swaps.push(`PartSwap(${q(o.role)}, ${q(cheaper.id)})`)
  }
  const looks = [
    ...(fixedShape(i.spec.form_factor) ? [] : [`ShapePick(${q(i.shape === 'pebble' ? 'puck' : 'pebble')})`]),
    `ColorPick(${q(GRADIENTS.ocean)})`,
    `ColorPick(${q(GRADIENTS.sunset)})`,
    'FinishPick("silk")',
  ]
  const wantsLooks = /look|colou?r|shape|sleek|cool|pretty|style|finish|box/.test(m)
  const sections: [string, string[]][] = wantsLooks ? [['Looks', looks], ['Cheaper parts', swaps]] : [['Cheaper parts', swaps], ['Looks', looks]]
  sections.forEach(([title, items], k) => {
    if (!items.length) return
    const names = items.slice(0, 5).map((e, j) => { lines.push(`o${k}_${j} = ${e}`); return `o${k}_${j}` })
    add(`s${k}`, `Section(${q(title)}, [${names.join(', ')}])`)
  })
  return [`root = Answer(${q(wantsLooks ? 'Ways to change the look' : 'What you can change')}, [${blocks.join(', ')}])`, ...lines].join('\n')
}
