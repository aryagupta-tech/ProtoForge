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
import { createProject, getProject, setProjectAnswers, setProjectCustom, setProjectEdit, type ProjectRow } from '@/lib/db'
import { providersFromEnv } from '@/lib/llm'
import { emit, hasRun, subscribe } from '@/lib/pipeline/bus'
import { existsSync, readFileSync } from 'node:fs'
import { getBlob } from '@/lib/blobs'
import { customFromEdit, editSpec, specDiff } from '@/lib/pipeline/edit'
import { artifactPath, replayFromDisk, runPipeline, type RunOptions } from '@/lib/pipeline/orchestrator'
import { Customization, PartChoiceLLM, Spec, STAGES, type StageEvent, type StageId } from '@/lib/schemas'

interface EditRecord { message: string; changes: string[]; diff: string[]; at: number; previous: unknown }

/** A project's chat edits, oldest first. */
function editsOf(p: ProjectRow): EditRecord[] {
  try { return JSON.parse(p.edits || '[]') as EditRecord[] } catch { return [] }
}

/** Rebuild options that keep a project's chat edits: the edited spec and the pick it started from. */
function runOptions(p: ProjectRow): RunOptions {
  const spec = p.spec_override ? Spec.safeParse(JSON.parse(p.spec_override)) : null
  const last = editsOf(p).at(-1)
  const previous = last ? PartChoiceLLM.safeParse(last.previous) : null
  return { specOverride: spec?.success ? spec.data : null, previous: previous?.success ? previous.data : null }
}

function readArtifact<T>(id: string, stage: StageId): T | null {
  const path = artifactPath(id, stage)
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : null
}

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
  const { spec_override, edits, ...rest } = p
  void spec_override; void edits
  return c.json({
    ...rest, answers: JSON.parse(p.answers), custom: custom.success ? custom.data : Customization.parse({}),
    edits: editsOf(p).map(({ message, changes, diff, at }) => ({ message, changes, diff, at })),
  })
})

/** Names and status for the device ids a browser remembers ("My devices"). Only ids asked for are returned. */
app.get('/projects', (c) => {
  const ids = (c.req.query('ids') ?? '').split(',').filter((x) => /^[a-f0-9-]{8}$/.test(x)).slice(0, 50)
  const out = ids.flatMap((id) => {
    const p = getProject(id)
    if (!p) return []
    const spec = readArtifact<{ name: string; summary: string }>(id, 'spec')
    const bom = readArtifact<{ tiers?: { per_unit_usd: number }[]; grand_total_usd: number }>(id, 'bom')
    return [{ id, name: spec?.name ?? p.prompt.slice(0, 40), summary: spec?.summary ?? '', status: p.status, created_at: p.created_at, edits: editsOf(p).length, unit_usd: bom?.tiers?.[0]?.per_unit_usd ?? bom?.grand_total_usd ?? null }]
  })
  return c.json({ projects: out })
})

const EditBody = z.object({ message: z.string().trim().min(3).max(500) })

/** A plain-English change to the design: the model edits the spec, then everything affected rebuilds. */
app.post('/projects/:id/edit', async (c) => {
  const p = getProject(c.req.param('id'))
  if (!p) return c.json({ error: 'not found' }, 404)
  if (p.status === 'running') return c.json({ error: 'the design is still building; try again when it finishes' }, 409)
  const body = EditBody.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'say what to change in 3-500 characters' }, 400)
  const current = runOptions(p).specOverride ?? readArtifact<Spec>(p.id, 'spec')
  if (!current) return c.json({ error: 'the design has no spec yet' }, 409)
  const spec = Spec.parse(current)
  let r: Awaited<ReturnType<typeof editSpec>>
  try {
    r = await editSpec(spec, body.data.message, (m) => console.log(`[edit ${p.id}] ${m}`))
  } catch (e) {
    return c.json({ error: `the model could not make that change: ${(e as Error).message.split('\n')[0]}` }, 502)
  }
  const custom = customFromEdit(Customization.parse(JSON.parse(p.custom || '{}')), r)
  const previous = readArtifact<{ choice?: unknown }>(p.id, 'parts')?.choice ?? null
  const diff = [...specDiff(spec, r.spec), ...(r.case_color ? [`case: ${r.case_color}`] : []), ...(r.case_shape ? [`case shape: ${r.case_shape}`] : []), ...(r.board_color ? [`board: ${r.board_color}`] : [])]
  const record: EditRecord = { message: body.data.message, changes: r.changes, diff, at: Date.now(), previous }
  setProjectEdit(p.id, r.spec, [...editsOf(p), record])
  setProjectCustom(p.id, custom)
  void runPipeline(p.id, { prompt: p.prompt, answers: JSON.parse(p.answers) }, custom, { specOverride: r.spec, previous: PartChoiceLLM.safeParse(previous).data ?? null })
  return c.json({ ok: true, changes: r.changes, diff, custom, provider: r.provider })
})

const AnswerBody = z.object({ answers: z.record(z.string(), z.string()) })

app.post('/projects/:id/answer', async (c) => {
  const p = getProject(c.req.param('id'))
  if (!p) return c.json({ error: 'not found' }, 404)
  const body = AnswerBody.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'answers must be an object of strings' }, 400)
  setProjectAnswers(p.id, body.data.answers)
  void runPipeline(p.id, { prompt: p.prompt, answers: body.data.answers }, JSON.parse(p.custom ?? '{}'), runOptions(p))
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
  void runPipeline(p.id, { prompt: p.prompt, answers: JSON.parse(p.answers) }, body.data, runOptions(p))
  return c.json({ ok: true, custom: body.data })
})

app.get('/projects/:id/stream', (c) => {
  const id = c.req.param('id')
  const project = getProject(id)
  if (!project) return c.json({ error: 'not found' }, 404)
  // After a restart the in-memory log is empty: resume an interrupted run (cached stages are
  // instant) or replay a finished one from disk.
  if (!hasRun(id)) {
    if (project.status === 'running') void runPipeline(id, { prompt: project.prompt, answers: JSON.parse(project.answers) }, JSON.parse(project.custom || '{}'), runOptions(project))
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
