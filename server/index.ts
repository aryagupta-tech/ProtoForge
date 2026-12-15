/**
 * ProtoForge API (Hono on Node). Owns pipeline jobs and SSE streams so long-running
 * work never lives inside Next's request handlers. Next proxies /api/* here.
 */
import { randomUUID } from 'node:crypto'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { z } from 'zod'
import { catalog } from '@/lib/catalog'
import { createProject, getProject } from '@/lib/db'
import { providersFromEnv } from '@/lib/llm'
import { subscribe } from '@/lib/pipeline/bus'
import { runPipeline } from '@/lib/pipeline/orchestrator'
import type { StageEvent } from '@/lib/schemas'

const app = new Hono().basePath('/api')

app.get('/health', (c) => {
  const cat = catalog()
  return c.json({
    ok: cat.issues.length === 0,
    llm_providers: providersFromEnv().map((p) => `${p.id}:${p.model}`),
    catalog: { parts: cat.parts.size, unverified: [...cat.parts.values()].filter((p) => !p.verified).length, issues: cat.issues.length },
    allow_unverified_parts: process.env.ALLOW_UNVERIFIED_PARTS === '1',
  })
})

const CreateBody = z.object({ prompt: z.string().trim().min(10).max(2000) })

app.post('/projects', async (c) => {
  const body = CreateBody.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'prompt must be 10-2000 characters' }, 400)
  const id = randomUUID().slice(0, 8)
  createProject(id, body.data.prompt)
  void runPipeline(id, { prompt: body.data.prompt, answers: {} })
  return c.json({ project_id: id })
})

app.get('/projects/:id', (c) => {
  const p = getProject(c.req.param('id'))
  return p ? c.json({ ...p, answers: JSON.parse(p.answers) }) : c.json({ error: 'not found' }, 404)
})

const AnswerBody = z.object({ answers: z.record(z.string(), z.string()) })

app.post('/projects/:id/answer', async (c) => {
  const p = getProject(c.req.param('id'))
  if (!p) return c.json({ error: 'not found' }, 404)
  const body = AnswerBody.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'answers must be an object of strings' }, 400)
  void runPipeline(p.id, { prompt: p.prompt, answers: body.data.answers })
  return c.json({ ok: true })
})

app.get('/projects/:id/stream', (c) => {
  const id = c.req.param('id')
  if (!getProject(id)) return c.json({ error: 'not found' }, 404)
  return streamSSE(c, async (stream) => {
    const queue: StageEvent[] = []
    let wake: (() => void) | null = null
    const { history, unsubscribe } = subscribe(id, (e) => {
      queue.push(e)
      wake?.()
    })
    queue.unshift(...history)
    let closed = false
    stream.onAbort(() => {
      closed = true
      unsubscribe()
      wake?.()
    })
    try {
      while (!closed) {
        while (queue.length) {
          const e = queue.shift()!
          await stream.writeSSE({ event: e.type, data: JSON.stringify(e) })
        }
        // Keep the stream open (the user may answer questions and re-run); ping every 15 s.
        await new Promise<void>((r) => {
          wake = r
          setTimeout(r, 15_000)
        })
        wake = null
        if (!closed && !queue.length) await stream.writeSSE({ event: 'ping', data: '{}' })
      }
    } finally {
      unsubscribe()
    }
  })
})

const port = Number(process.env.API_PORT ?? 8787)
serve({ fetch: app.fetch, port, hostname: '0.0.0.0' }, () => {
  const providers = providersFromEnv()
  console.log(`ProtoForge API on :${port}. LLM providers: ${providers.map((p) => `${p.id}(${p.model})`).join(' -> ') || 'NONE - set keys in .env'}`)
})
