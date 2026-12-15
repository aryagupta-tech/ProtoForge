import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { checkReply, extractJson, generateStructured, providersFromEnv, type Provider } from '@/lib/llm'

const Schema = z.object({ name: z.string(), n: z.number().int() })
const fake: Provider = { id: 'fake', baseURL: 'http://fake', apiKey: 'k', model: 'm' }
const reply = (content: string, finish = 'stop') =>
  new Response(JSON.stringify({ model: 'm', choices: [{ message: { content }, finish_reason: finish }] }), { status: 200 })

afterEach(() => vi.unstubAllGlobals())
process.env.LLM_RECORD = '0'

describe('extractJson', () => {
  it('handles code fences and leading prose', () => {
    expect(extractJson('Sure:\n```json\n{"a":1}\n```')).toEqual({ a: 1 })
    expect(extractJson('here you go {"a":2} thanks')).toEqual({ a: 2 })
  })
})

describe('checkReply', () => {
  it('reports schema errors with paths', () => {
    const r = checkReply('{"name":"x","n":1.5}', Schema)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors[0]).toMatch(/^n:/)
  })
  it('runs semantic validation', () => {
    const r = checkReply('{"name":"x","n":1}', Schema, (d) => (d.n < 2 ? ['n too small'] : []))
    expect(r).toEqual({ ok: false, errors: ['n too small'] })
  })
})

describe('generateStructured', () => {
  it('feeds the exact validation error back and repairs', async () => {
    const bodies: any[] = []
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)))
      return bodies.length === 1 ? reply('{"name":"x"}') : reply('{"name":"x","n":3}')
    })
    vi.stubGlobal('fetch', fetchMock)
    const r = await generateStructured({ task: 't', schema: Schema, system: 's', user: 'u', providers: [fake] })
    expect(r).toMatchObject({ data: { name: 'x', n: 3 }, attempts: 2, provider: 'fake' })
    const repairMsg = bodies[1].messages.at(-1).content
    expect(repairMsg).toContain('n: ')
  })

  it('treats a truncated (repetition) reply as invalid', async () => {
    let calls = 0
    vi.stubGlobal('fetch', vi.fn(async () => (++calls === 1 ? reply('{"name":"display_text","display_text"', 'length') : reply('{"name":"x","n":1}'))))
    const r = await generateStructured({ task: 't', schema: Schema, system: 's', user: 'u', providers: [fake] })
    expect(r.attempts).toBe(2)
  })

  it('fails over to the next provider on HTTP 403', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      url.startsWith('http://down') ? new Response('forbidden', { status: 403 }) : reply('{"name":"ok","n":1}')))
    const r = await generateStructured({
      task: 't', schema: Schema, system: 's', user: 'u',
      providers: [{ ...fake, id: 'down', baseURL: 'http://down' }, fake],
    })
    expect(r.provider).toBe('fake')
  })

  it('fails loudly after max repairs', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply('{"name":1}')))
    await expect(generateStructured({ task: 't', schema: Schema, system: 's', user: 'u', providers: [fake] })).rejects.toThrow(/failed/)
  })
})

describe('providersFromEnv', () => {
  it('skips providers without keys and keeps order', () => {
    expect(providersFromEnv({ LLM_PROVIDERS: 'nexus,groq', GROQ_API_KEY: 'g' }).map((p) => `${p.id}:${p.model}`)).toEqual(['groq:openai/gpt-oss-120b'])
    expect(providersFromEnv({ NEXUS_API_KEY: 'n', GROQ_API_KEY: 'g' }).map((p) => p.id)).toEqual(['nexus', 'groq'])
  })
})
