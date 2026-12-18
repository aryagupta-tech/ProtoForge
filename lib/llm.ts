/**
 * The ONLY module that talks to an LLM.
 *
 * Provider chain (all OpenAI-compatible Chat Completions, plain fetch, no SDK):
 *   1. nexus - Fireworks Nexus Auto (model "auto")
 *   2. groq  - free backup: open-weight gpt-oss-120b on Groq's free tier
 * then, if every provider is unavailable, a recorded response for the exact
 * same request (fixtures/llm) is replayed.
 *
 * Every response is parsed and validated against a Zod schema. On a parse or
 * validation failure the exact error is sent back to the model for at most
 * `maxRepairs` repair attempts; then the next provider is tried; then we fail loudly.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'

export interface Provider {
  id: string
  baseURL: string
  apiKey: string
  model: string
}

type Msg = { role: 'system' | 'user' | 'assistant'; content: string }

const PROVIDER_DEFAULTS: Record<string, { baseURL: string; model: string }> = {
  nexus: { baseURL: 'https://api.fireworks.ai/inference/v1', model: 'auto' },
  groq: { baseURL: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-120b' },
}

/** Providers in priority order, from env. A provider without a key is skipped. */
export function providersFromEnv(env: Record<string, string | undefined> = process.env): Provider[] {
  const order = (env.LLM_PROVIDERS ?? 'nexus,groq').split(',').map((s) => s.trim()).filter(Boolean)
  const out: Provider[] = []
  for (const id of order) {
    const up = id.toUpperCase()
    const def = PROVIDER_DEFAULTS[id]
    const apiKey = env[`${up}_API_KEY`]
    const baseURL = env[`${up}_BASE_URL`] ?? def?.baseURL
    const model = env[`${up}_MODEL`] ?? def?.model
    if (apiKey && baseURL && model) out.push({ id, baseURL, apiKey, model })
  }
  return out
}

export class LlmError extends Error {
  constructor(message: string, readonly details: string[] = []) {
    super(message)
  }
}

/** Transport-level failure: try the next provider. */
class ProviderUnavailable extends Error {}

export interface GenerateOptions<T> {
  /** Stable task name, e.g. "spec". Used for the JSON schema name and fixture paths. */
  task: string
  schema: z.ZodType<T>
  system: string
  user: string
  /** Extra semantic validation; return human-readable errors to trigger a repair. */
  validate?: (data: T) => string[]
  maxRepairs?: number
  maxTokens?: number
  log?: (message: string) => void
  providers?: Provider[]
}

export interface GenerateResult<T> {
  data: T
  provider: string
  model: string
  attempts: number
  replayed: boolean
}

const FIXTURE_DIR = join(process.cwd(), 'fixtures', 'llm')

export function jsonSchemaFor(schema: z.ZodType): Record<string, unknown> {
  const js = z.toJSONSchema(schema) as Record<string, unknown>
  delete js.$schema
  return js
}

function requestKey(task: string, system: string, user: string, schema: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify([task, system, user, schema])).digest('hex').slice(0, 16)
}

/** Extract the JSON object from a model reply (tolerates code fences / leading prose). */
export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/)
  const body = (fenced ? fenced[1] : text).trim()
  try {
    return JSON.parse(body)
  } catch {
    const start = body.indexOf('{')
    const end = body.lastIndexOf('}')
    if (start >= 0 && end > start) return JSON.parse(body.slice(start, end + 1))
    throw new Error('reply is not valid JSON')
  }
}

function formatZodError(err: z.ZodError): string[] {
  return err.issues.map((i) => `${i.path.length ? i.path.join('.') : '(root)'}: ${i.message}`)
}

/** Validate raw model text against schema + semantic checks. Returns data or a list of errors. */
export function checkReply<T>(
  text: string,
  schema: z.ZodType<T>,
  validate?: (d: T) => string[],
): { ok: true; data: T } | { ok: false; errors: string[] } {
  let raw: unknown
  try {
    raw = extractJson(text)
  } catch (e) {
    return { ok: false, errors: [(e as Error).message] }
  }
  const parsed = schema.safeParse(raw)
  if (!parsed.success) return { ok: false, errors: formatZodError(parsed.error) }
  const semantic = validate?.(parsed.data) ?? []
  return semantic.length ? { ok: false, errors: semantic } : { ok: true, data: parsed.data }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

interface Completion {
  content: string
  finish: string
  model: string
}

async function complete(
  p: Provider,
  messages: Msg[],
  responseFormat: Record<string, unknown> | null,
  maxTokens: number,
  log: (m: string) => void,
): Promise<Completion> {
  for (let rateRetry = 0; ; rateRetry++) {
    let res: Response
    try {
      res = await fetch(`${p.baseURL}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${p.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: p.model,
          messages,
          temperature: 0.2,
          max_tokens: maxTokens,
          ...(responseFormat ? { response_format: responseFormat } : {}),
        }),
        signal: AbortSignal.timeout(Number(process.env.LLM_TIMEOUT_MS ?? 90_000)),
      })
    } catch (e) {
      throw new ProviderUnavailable(`${p.id}: network error / timeout (${(e as Error).message})`)
    }
    const body = await res.text()
    if (res.ok) {
      const d = JSON.parse(body)
      return {
        content: d.choices?.[0]?.message?.content ?? '',
        finish: d.choices?.[0]?.finish_reason ?? 'unknown',
        model: d.model ?? p.model,
      }
    }
    // Free tiers rate-limit per minute: wait briefly and retry the same provider.
    const retryAfter = Number(res.headers.get('retry-after'))
    if (res.status === 429 && rateRetry < 2 && retryAfter > 0 && retryAfter <= 30) {
      log(`${p.id}: rate limited, waiting ${retryAfter}s`)
      await sleep(retryAfter * 1000)
      continue
    }
    if (res.status === 400 && /response_format|json_schema|schema/i.test(body)) {
      throw new UnsupportedFormat(body.slice(0, 300))
    }
    throw new ProviderUnavailable(`${p.id}: HTTP ${res.status} ${body.slice(0, 200)}`)
  }
}

class UnsupportedFormat extends Error {}

/** Try one provider: up to 1 + maxRepairs attempts with the exact errors fed back. */
async function tryProvider<T>(
  p: Provider,
  o: GenerateOptions<T>,
  schemaJson: Record<string, unknown>,
  log: (m: string) => void,
): Promise<{ data: T; model: string; attempts: number; raw: string }> {
  const maxRepairs = o.maxRepairs ?? 2
  let format: Record<string, unknown> | null = {
    type: 'json_schema',
    json_schema: { name: o.task, strict: false, schema: schemaJson },
  }
  const system = () =>
    format
      ? o.system
      : `${o.system}\n\nReply with ONE JSON object only, matching this JSON schema exactly:\n${JSON.stringify(schemaJson)}`
  const convo: Msg[] = [{ role: 'user', content: o.user }]
  let lastErrors: string[] = []
  for (let attempt = 1; attempt <= maxRepairs + 1; attempt++) {
    let c: Completion
    try {
      c = await complete(p, [{ role: 'system', content: system() }, ...convo], format, o.maxTokens ?? 4000, log)
    } catch (e) {
      if (e instanceof UnsupportedFormat && format) {
        log(`${p.id}: json_schema mode unsupported, falling back to JSON-in-prompt`)
        format = { type: 'json_object' }
        attempt--
        continue
      }
      throw e
    }
    const result =
      c.finish === 'length'
        ? { ok: false as const, errors: ['Output was cut off at the token limit. Return a compact JSON object with no repetition.'] }
        : checkReply(c.content, o.schema, o.validate)
    if (result.ok) return { data: result.data, model: c.model, attempts: attempt, raw: c.content }
    lastErrors = result.errors
    log(`${p.id} (${c.model}) attempt ${attempt} invalid: ${result.errors.slice(0, 3).join(' | ')}`)
    convo.push(
      { role: 'assistant', content: c.content.slice(0, 6000) },
      {
        role: 'user',
        content: `Your reply failed validation:\n- ${result.errors.join('\n- ')}\n\nReturn the corrected JSON object only.`,
      },
    )
  }
  throw new LlmError(`${p.id}: reply still invalid after ${maxRepairs} repair attempts`, lastErrors)
}

export async function generateStructured<T>(o: GenerateOptions<T>): Promise<GenerateResult<T>> {
  const log = o.log ?? (() => {})
  const schemaJson = jsonSchemaFor(o.schema)
  const key = requestKey(o.task, o.system, o.user, schemaJson)
  const fixturePath = join(FIXTURE_DIR, o.task, `${key}.json`)

  const replay = () => {
    if (!existsSync(fixturePath)) return null
    const rec = JSON.parse(readFileSync(fixturePath, 'utf8'))
    const r = checkReply(rec.raw, o.schema, o.validate)
    return r.ok ? { data: r.data, provider: `replay:${rec.provider}`, model: rec.model, attempts: 0, replayed: true } : null
  }

  if (process.env.LLM_MODE === 'replay') {
    const r = replay()
    if (r) return r
    throw new LlmError(`LLM_MODE=replay but no recorded response for ${o.task}/${key}`)
  }

  const providers = o.providers ?? providersFromEnv()
  const failures: string[] = []
  for (const p of providers) {
    try {
      log(`calling ${p.id} (${p.model})`)
      const r = await tryProvider(p, o, schemaJson, log)
      if (process.env.LLM_RECORD !== '0') {
        mkdirSync(join(FIXTURE_DIR, o.task), { recursive: true })
        writeFileSync(
          fixturePath,
          JSON.stringify({ task: o.task, provider: p.id, model: r.model, raw: r.raw, recorded_at: new Date().toISOString() }, null, 2),
        )
      }
      return { data: r.data, provider: p.id, model: r.model, attempts: r.attempts, replayed: false }
    } catch (e) {
      const msg = e instanceof LlmError ? `${e.message}: ${e.details.join('; ')}` : (e as Error).message
      failures.push(msg)
      log(`${p.id} failed: ${msg}`)
    }
  }

  const r = replay()
  if (r) {
    log('all providers unavailable - replaying recorded response')
    return r
  }
  if (!providers.length) failures.push('no LLM provider configured (set NEXUS_API_KEY and/or GROQ_API_KEY in .env)')
  throw new LlmError(`LLM call "${o.task}" failed`, failures)
}

export interface StreamOptions {
  system: string
  user: string
  maxTokens?: number
  log?: (message: string) => void
  providers?: Provider[]
  signal?: AbortSignal
}

/**
 * Stream a plain-text reply (used for OpenUI Lang answers), Nexus first. A provider that
 * fails before sending any text is skipped for the next; once text has flowed, a failure
 * is thrown so the caller can finish the answer another way.
 */
export async function* streamText(o: StreamOptions): AsyncGenerator<string, { provider: string; model: string; finish: string }> {
  const log = o.log ?? (() => {})
  const providers = o.providers ?? providersFromEnv()
  const failures: string[] = []
  for (const p of providers) {
    let sent = false
    try {
      log(`streaming from ${p.id} (${p.model})`)
      const res = await fetch(`${p.baseURL}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${p.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: p.model, stream: true, temperature: 0.3, max_tokens: o.maxTokens ?? 4000,
          messages: [{ role: 'system', content: o.system }, { role: 'user', content: o.user }],
        }),
        signal: o.signal ? AbortSignal.any([o.signal, AbortSignal.timeout(Number(process.env.LLM_TIMEOUT_MS ?? 90_000))]) : AbortSignal.timeout(Number(process.env.LLM_TIMEOUT_MS ?? 90_000)),
      })
      if (!res.ok || !res.body) throw new ProviderUnavailable(`${p.id}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`)
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
      let buf = ''
      let model = p.model
      let finish = 'unknown'
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buf += value
        let nl: number
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim()
          buf = buf.slice(nl + 1)
          if (!line.startsWith('data:')) continue
          const data = line.slice(5).trim()
          if (data === '[DONE]') return { provider: p.id, model, finish }
          let d: { model?: string; choices?: { delta?: { content?: string | null }; finish_reason?: string | null }[] }
          try { d = JSON.parse(data) } catch { continue }
          if (d.model) model = d.model
          if (d.choices?.[0]?.finish_reason) finish = d.choices[0].finish_reason
          const text = d.choices?.[0]?.delta?.content
          if (text) { sent = true; yield text }
        }
      }
      return { provider: p.id, model, finish: finish === 'unknown' ? 'disconnected' : finish }
    } catch (e) {
      if (sent || o.signal?.aborted) throw e
      failures.push((e as Error).message)
      log(`${p.id} failed: ${(e as Error).message}`)
    }
  }
  throw new LlmError('no model could answer', providers.length ? failures : ['no LLM provider configured'])
}
