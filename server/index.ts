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
import { createProject, getProject, setProjectAnswers, setProjectCustom } from '@/lib/db'
import { providersFromEnv } from '@/lib/llm'
import { emit, hasRun, subscribe } from '@/lib/pipeline/bus'
import { existsSync, readFileSync } from 'node:fs'
import { getBlob } from '@/lib/blobs'
import { artifactPath, replayFromDisk, runPipeline } from '@/lib/pipeline/orchestrator'
import { Customization, STAGES, type StageEvent, type StageId } from '@/lib/schemas'

const app = new Hono().basePath('/api')

const TYPES: Record<string, string> = { stl: 'model/stl', zip: 'application/zip' }

/** Full stage artifact as stored on disk (the SSE stream carries a trimmed copy). */
app.get('/projects/:id/artifacts/:stage', (c) => {
  const stage = c.req.param('stage') as StageId
  if (!STAGES.includes(stage) || !getProject(c.req.param('id'))) return c.json({ error: 'not found' }, 404)
  const p = artifactPath(c.req.param('id'), stage)
  if (!existsSync(p)) return c.json({ error: 'not built yet' }, 404)
  return c.body(readFileSync(p, 'utf8'), 200, { 'Content-Type': 'application/json' })
})

app.get('/blobs/:name', (c) => {
  const name = c.req.param('name')
  const data = getBlob(name)
  if (!data) return c.json({ error: 'not found' }, 404)
  const ext = name.split('.').pop()!
  return c.body(new Uint8Array(data), 200, { 'Content-Type': TYPES[ext] ?? 'application/octet-stream', 'Cache-Control': 'public, max-age=31536000, immutable' })
})

app.get('/projects/:id/export.zip', (c) => {
  const p = artifactPath(c.req.param('id'), 'export')
  if (!existsSync(p)) return c.json({ error: 'the package is not built yet' }, 404)
  const { zip } = JSON.parse(readFileSync(p, 'utf8')) as { zip: string }
  const spec = JSON.parse(readFileSync(artifactPath(c.req.param('id'), 'spec'), 'utf8')) as { name: string }
  const data = getBlob(zip)
  if (!data) return c.json({ error: 'package file missing' }, 404)
  const file = `${spec.name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'protoforge'}.zip`
  return c.body(new Uint8Array(data), 200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${file}"` })
})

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

/** Client-side crashes, so they show up in the server log instead of only in someone's browser. */
app.post('/client-error', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { message?: string; stack?: string; url?: string; digest?: string } | null
  if (body) console.error(`[client-error] ${String(body.url ?? '').slice(0, 200)} ${String(body.message ?? '').slice(0, 500)}\n${String(body.stack ?? '').slice(0, 1500)}`)
  return c.json({ ok: true })
})

app.get('/projects/:id', (c) => {
  const p = getProject(c.req.param('id'))
  if (!p) return c.json({ error: 'not found' }, 404)
  // Always the full shape, defaults filled, whatever is stored.
  const custom = Customization.safeParse(JSON.parse(p.custom || '{}'))
  return c.json({ ...p, answers: JSON.parse(p.answers), custom: custom.success ? custom.data : Customization.parse({}) })
})

const AnswerBody = z.object({ answers: z.record(z.string(), z.string()) })

app.post('/projects/:id/answer', async (c) => {
  const p = getProject(c.req.param('id'))
  if (!p) return c.json({ error: 'not found' }, 404)
  const body = AnswerBody.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'answers must be an object of strings' }, 400)
  setProjectAnswers(p.id, body.data.answers)
  void runPipeline(p.id, { prompt: p.prompt, answers: body.data.answers }, JSON.parse(p.custom ?? '{}'))
  return c.json({ ok: true })
})

/** Save the person's changes (parts, settings, case, board) and rebuild everything downstream. */
app.post('/projects/:id/customize', async (c) => {
  const p = getProject(c.req.param('id'))
  if (!p) return c.json({ error: 'not found' }, 404)
  const raw = (await c.req.json().catch(() => null)) as { custom?: unknown } | null
  const body = Customization.safeParse(raw?.custom)
  if (!body.success) return c.json({ error: body.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') }, 400)
  setProjectCustom(p.id, body.data)
  void runPipeline(p.id, { prompt: p.prompt, answers: JSON.parse(p.answers) }, body.data)
  return c.json({ ok: true, custom: body.data })
})

app.get('/projects/:id/stream', (c) => {
  const id = c.req.param('id')
  const project = getProject(id)
  if (!project) return c.json({ error: 'not found' }, 404)
  // After a restart the in-memory log is empty: resume an interrupted run (cached stages are
  // instant) or replay a finished one from disk.
  if (!hasRun(id)) {
    if (project.status === 'running') void runPipeline(id, { prompt: project.prompt, answers: JSON.parse(project.answers) }, JSON.parse(project.custom || '{}'))
    else for (const e of replayFromDisk(id, project.status)) emit(id, e)
  }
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
