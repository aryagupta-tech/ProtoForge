import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { streamText } from '@/lib/llm'
import { assistContext, assistPrompt, checkAnswer, fallbackAnswer, stripFences, type AssistInput } from '@/lib/openui/assist'
import { assembleParts } from '@/lib/pipeline/assemble'
import { Customization, type PartChoiceLLM, type Spec } from '@/lib/schemas'

process.env.ALLOW_UNVERIFIED_PARTS = '1'
afterEach(() => vi.unstubAllGlobals())

const spec: Spec = {
  name: 'Item tracker', summary: 'A Bluetooth tag that beeps.',
  functions: [{ id: 'ble', rationale: 'asked' }, { id: 'audible_alert', rationale: 'asked' }, { id: 'status_led', rationale: 'asked' }],
  inputs: [], outputs: [], power: { source: 'usb_c', target_runtime_hours: null }, connectivity: 'ble',
  constraints: { max_size_mm: null, cost_ceiling_usd: null, environment: 'indoor' },
  parameters: [{ key: 'beep_seconds', value: 5, unit: 's', rationale: 'long enough to find it' }],
  form_factor: 'tag', bought_modules: [], assumptions: [], open_questions: [],
}
const choice: PartChoiceLLM = {
  mcu: { catalog_id: 'nrf52840_mdbt50q', rationale: 'BLE' },
  choices: [
    { functions: ['audible_alert'], catalog_id: 'buzzer_mlt8530', qty: 1, rationale: 'beep' },
    { functions: ['status_led'], catalog_id: 'led_amber_0603', qty: 1, rationale: 'blink' },
  ],
  unmet: [],
}
const { parts, options } = assembleParts(spec, choice)
const input: AssistInput = {
  spec, parts: { parts, alternatives: [], unmet: [], options }, custom: Customization.parse({}), bom: null, checks: null,
  board: { width: 40, height: 30 }, caseSize: { l: 52, w: 42, h: 18 }, shape: 'puck',
}

describe('design assistant (OpenUI)', () => {
  it('builds the system prompt from the OpenUI library: syntax, every component, ProtoForge rules', () => {
    const p = assistPrompt()
    expect(p).toContain('root = Answer(')
    for (const c of ['Answer(title: string', 'PartSwap(role: string, partId: string', 'ShapePick(', 'ColorPick(', 'FinishPick(', 'MaskPick(', 'ParamSet(', 'EditButton(', 'Section(', 'Stats(']) expect(p).toContain(c)
    expect(p).toContain('Never invent part ids or prices')
  })

  it('gives the model the real roles, part ids, prices and parameter keys', () => {
    const c = assistContext(input)
    expect(c).toContain('"mcu": nrf52840_mdbt50q')
    expect(c).toMatch(/esp32_c3_mini_1 = ESP32-C3-MINI-1-N4 @ \$\d+\.\d\d/)
    expect(c).toContain('beep_seconds = 5 s')
    expect(c).toContain('removable: partId "none"')
  })

  it('accepts a real Nexus answer', () => {
    const r = checkAnswer(readFileSync('tests/fixtures/assist-nexus-tracker.txt', 'utf8'))
    expect(r).toMatchObject({ ok: true, errors: [] })
    expect(r.blocks).toBe(5)
  })

  it('rejects prose, unknown components and missing props; tolerates code fences', () => {
    expect(checkAnswer('Sure! Here are some ideas.').ok).toBe(false)
    expect(checkAnswer('root = Answer("x", [Chart("a")])').ok).toBe(false)
    expect(checkAnswer('root = Answer("x", [PartSwap("mcu")])').ok).toBe(false)
    expect(checkAnswer('root = Answer("x", [])').ok).toBe(false)
    // cut off mid-stream: parses, but must not count as an answer
    expect(checkAnswer('root = Answer("x", [a, b])\na = Text("hi")\nb = Section("C", [o])\no = ColorPick("grad:#1a2a6c>#2193b0>#6dd5').ok).toBe(false)
    expect(checkAnswer('root = Answer("x", [a, b])\na = Text("hi")').ok).toBe(false)
    expect(checkAnswer('```openui\nroot = Answer("x", [t])\nt = Text("hi")\n```').ok).toBe(true)
    expect(stripFences('```\nroot = A()\n```')).toBe('root = A()')
  })

  it('falls back to a valid rule-based answer built only from real options', () => {
    for (const q of ['make it cheaper', 'make it look cooler', '?']) {
      const a = fallbackAnswer(input, q)
      expect(checkAnswer(a).ok).toBe(true)
      for (const [, role, id] of a.matchAll(/PartSwap\("([^"]+)", "([^"]+)"/g)) {
        const o = options!.find((x) => x.role === role)!
        expect(o.choices.some((c) => c.id === id)).toBe(true)
      }
    }
    expect(fallbackAnswer(input, 'cheaper')).toContain('PartSwap("mcu"')
  })
})

const sse = (chunks: string[]) => new Response(new ReadableStream({
  start(c) {
    const enc = new TextEncoder()
    for (const t of chunks) c.enqueue(enc.encode(`data: ${JSON.stringify({ model: 'm1', choices: [{ delta: { content: t } }] })}\n\n`))
    c.enqueue(enc.encode('data: [DONE]\n\n'))
    c.close()
  },
}), { status: 200 })
const providers = [{ id: 'nexus', baseURL: 'https://a', apiKey: 'k', model: 'auto' }, { id: 'groq', baseURL: 'https://b', apiKey: 'k', model: 'x' }]

async function drain(g: AsyncGenerator<string, { provider: string; model: string }>) {
  let text = ''
  for (;;) { const r = await g.next(); if (r.done) return { text, ...r.value }; text += r.value }
}

describe('streamText', () => {
  it('streams deltas from the first provider', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => sse(['root = ', 'Answer("a", [])'])))
    expect(await drain(streamText({ system: 's', user: 'u', providers }))).toMatchObject({ text: 'root = Answer("a", [])', provider: 'nexus', model: 'm1' })
  })

  it('moves to the next provider when one fails before sending text', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.startsWith('https://a') ? new Response('down', { status: 503 }) : sse(['ok']))))
    expect(await drain(streamText({ system: 's', user: 'u', providers }))).toMatchObject({ text: 'ok', provider: 'groq' })
  })

  it('fails loudly when no provider answers', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })))
    await expect(drain(streamText({ system: 's', user: 'u', providers }))).rejects.toThrow('no model could answer')
    await expect(drain(streamText({ system: 's', user: 'u', providers: [] }))).rejects.toThrow('no model could answer')
  })
})
