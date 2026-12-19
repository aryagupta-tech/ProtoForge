/**
 * ProtoForge API (Hono on Node). Owns pipeline jobs and SSE streams so long-running
 * work never lives inside Next's request handlers. Next proxies /api/* here.
 */
import { randomUUID } from 'node:crypto'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { stream, streamSSE } from 'hono/streaming'
import { z } from 'zod'
import { catalog } from '@/lib/catalog'
import { allOrders, createOrder, createProject, getProject, ordersFor, setProjectAnswers, setProjectCustom, setProjectEdit, type ProjectRow } from '@/lib/db'
import { ORDER_STEPS, OrderRequest, quote } from '@/lib/orders'
import { providersFromEnv, streamText } from '@/lib/llm'
import { assistContext, assistPrompt, checkAnswer, fallbackAnswer, type AssistInput } from '@/lib/openui/assist'
import { emit, hasRun, subscribe } from '@/lib/pipeline/bus'
import { existsSync, readFileSync } from 'node:fs'
import { getBlob } from '@/lib/blobs'
import { customFromEdit, editSpec, specDiff } from '@/lib/pipeline/edit'
import type { PcbArtifact } from '@/lib/pipeline/stages/pcb'
import { artifactPath, replayFromDisk, runPipeline, type RunOptions } from '@/lib/pipeline/orchestrator'
import { resolvedCustom } from '@/lib/enclosure/profile'
import { Customization, PartChoiceLLM, Spec, STAGES, shapeFor, type Bom, type CheckResult, type Enclosure, caseColorName, isCaseColor, type PartSelection, type StageEvent, type StageId } from '@/lib/schemas'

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

app.get('/catalog/:id', (c) => {
  const p = catalog().parts.get(c.req.param('id'))
  if (!p) return c.json({ error: 'not found' }, 404)
  return c.json({
    id: p.id, mpn: p.mpn, manufacturer: p.manufacturer, description: p.description, category: p.category, lcsc: p.lcsc,
    datasheet_url: p.datasheet_url ?? null, notes: p.notes ?? null, dimensions_mm: p.dimensions_mm, verified: p.verified,
  })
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

/** Price to have N units made and shipped (estimate until the design review). */
app.get('/projects/:id/quote', (c) => {
  const id = c.req.param('id')
  const bom = readArtifact<Bom>(id, 'bom')
  if (!bom) return c.json({ error: 'the design is not finished yet' }, 409)
  const qty = Math.min(1000, Math.max(1, Math.round(Number(c.req.query('qty') ?? 1)) || 1))
  const parts = bom.lines.reduce((s, l) => s + l.refs.length, 0)
  return c.json({ quote: quote(bom, qty, c.req.query('country') ?? '', parts), steps: ORDER_STEPS })
})

const orderHits = new Map<string, number[]>()
/** Ask for a finished design to be manufactured and shipped. Records the request and an immutable snapshot of the package. */
app.post('/projects/:id/orders', async (c) => {
  const id = c.req.param('id')
  const p = getProject(id)
  if (!p) return c.json({ error: 'not found' }, 404)
  if (p.status !== 'ok') return c.json({ error: 'Finish the design first: only a complete package can be manufactured.' }, 409)
  const bom = readArtifact<Bom>(id, 'bom')
  const pkg = readArtifact<{ zip: string }>(id, 'export')
  const spec = readArtifact<{ name: string }>(id, 'spec')
  if (!bom || !pkg || !spec) return c.json({ error: 'The manufacturing package is missing; rebuild the design.' }, 409)
  const ip = c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for') ?? 'local'
  const recent = (orderHits.get(ip) ?? []).filter((t) => Date.now() - t < 3600_000)
  if (recent.length >= 5) return c.json({ error: 'Too many orders from this connection in the last hour.' }, 429)
  const body = OrderRequest.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: body.error.issues.map((i) => `${i.path.join('.') || 'order'}: ${i.message}`).join('; ') }, 400)
  const o = body.data
  const parts = bom.lines.reduce((s, l) => s + l.refs.length, 0)
  const q = quote(bom, o.qty, o.address.country, parts)
  const orderId = `PF-${randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase()}`
  createOrder({
    id: orderId, project_id: id, qty: o.qty,
    contact: JSON.stringify({ name: o.name, email: o.email, phone: o.phone, address: o.address, notes: o.notes }),
    quote: JSON.stringify(q),
    snapshot: JSON.stringify({ name: spec.name, package_zip: pkg.zip, custom: resolvedCustom(Customization.parse(JSON.parse(p.custom || '{}')), readArtifact<Enclosure>(id, 'enclosure')?.params), tiers: bom.tiers ?? [] }),
  })
  orderHits.set(ip, [...recent, Date.now()])
  console.log(`[order] ${orderId} ${o.qty} x ${spec.name} (project ${id}) total ${q.total_usd} USD`)
  return c.json({ order: { id: orderId, status: 'received', qty: o.qty, quote: q, created_at: Date.now() }, steps: ORDER_STEPS }, 201)
})

/** This design's orders, without contact details. */
app.get('/projects/:id/orders', (c) => c.json({
  orders: ordersFor(c.req.param('id')).map((o) => ({ id: o.id, status: o.status, qty: o.qty, total_usd: (JSON.parse(o.quote) as { total_usd: number }).total_usd, created_at: o.created_at })),
}))

/** Every order with contact details, for the maker. Needs ADMIN_TOKEN. */
app.get('/orders', (c) => {
  const token = process.env.ADMIN_TOKEN
  if (!token || c.req.header('x-admin-token') !== token) return c.json({ error: 'not found' }, 404)
  return c.json({ orders: allOrders().map((o) => ({ ...o, contact: JSON.parse(o.contact), quote: JSON.parse(o.quote), snapshot: JSON.parse(o.snapshot) })) })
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
  const diff = [...specDiff(spec, r.spec), ...(r.case_color && isCaseColor(r.case_color) ? [`case: ${caseColorName(r.case_color)}`] : []), ...(r.case_finish ? [`finish: ${r.case_finish}`] : []), ...(r.case_shape ? [`case shape: ${r.case_shape}`] : []), ...(r.board_color ? [`board: ${r.board_color}`] : [])]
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
  if (p.status === 'running') return c.json({ error: 'the design is still building; try again when it finishes' }, 409)
  const shape = body.data.enclosure.shape
  if (shape) {
    const layout = readArtifact<PcbArtifact>(p.id, 'pcb')?.board.layout
    if ((shape === 'mouse') !== (layout === 'mouse') || (layout === 'keyboard' && shape !== 'box'))
      return c.json({ error: 'This shape does not fit the board layout.' }, 400)
  }
  // A part swap must name a role this design has and a catalog part that does that job.
  const options = readArtifact<PartSelection>(p.id, 'parts')?.options
  if (options) for (const [role, id] of Object.entries(body.data.parts)) {
    const o = options.find((x) => x.role === role)
    if (!o) return c.json({ error: `parts.${role}: this design has no part for that job` }, 400)
    if (id === null ? !o.removable : !o.choices.some((ch) => ch.id === id)) return c.json({ error: `parts.${role}: ${id === null ? 'this part cannot be left out' : `${id} cannot do this job`}` }, 400)
  }
  setProjectCustom(p.id, body.data)
  void runPipeline(p.id, { prompt: p.prompt, answers: JSON.parse(p.answers) }, body.data, runOptions(p))
  return c.json({ ok: true, custom: body.data })
})

const AssistBody = z.object({ message: z.string().trim().min(2).max(500) })
/** Marks where a broken streamed answer is replaced by the rule-based one. */
export const ASSIST_REPLACE = '\n%%PF_REPLACE%%\n'

/**
 * The design assistant. The model answers in OpenUI Lang (see lib/openui/assist.ts), streamed
 * as plain text; the browser renders it as controls that change the design. An answer that
 * does not parse is replaced by a rule-based one built from the same design data.
 */
app.post('/projects/:id/assist', async (c) => {
  const p = getProject(c.req.param('id'))
  if (!p) return c.json({ error: 'not found' }, 404)
  const body = AssistBody.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'ask in 2-500 characters' }, 400)
  const spec = Spec.safeParse(runOptions(p).specOverride ?? readArtifact<Spec>(p.id, 'spec'))
  if (!spec.success) return c.json({ error: 'the design has no spec yet' }, 409)
  const custom = Customization.parse(JSON.parse(p.custom || '{}'))
  const pcb = readArtifact<PcbArtifact>(p.id, 'pcb')
  const enc = readArtifact<Enclosure>(p.id, 'enclosure')
  const input: AssistInput = {
    spec: spec.data, parts: readArtifact<PartSelection>(p.id, 'parts'), custom: resolvedCustom(custom, enc?.params), bom: readArtifact<Bom>(p.id, 'bom'),
    checks: readArtifact<CheckResult[]>(p.id, 'checks'), board: pcb?.board.outline ?? null, caseSize: enc?.outer ?? null,
    shape: enc?.params.shape ?? custom.enclosure.shape ?? shapeFor(spec.data.form_factor).shape,
  }
  const user = `${assistContext(input)}\n\nTHE PERSON ASKS: ${body.data.message}`
  const log = (m: string) => console.log(`[assist ${p.id}] ${m}`)
  c.header('Content-Type', 'text/plain; charset=utf-8')
  c.header('Cache-Control', 'no-cache, no-transform')
  c.header('X-Accel-Buffering', 'no')
  return stream(c, async (out) => {
    const ac = new AbortController()
    out.onAbort(() => ac.abort())
    let text = ''
    let source = 'rules'
    try {
      const gen = streamText({ system: assistPrompt(), user, log, signal: ac.signal })
      for (;;) {
        const r = await gen.next()
        if (r.done) { source = `${r.value.provider}:${r.value.model}`; if (r.value.finish !== 'stop') log(`stream ended: ${r.value.finish}`); break }
        text += r.value
        await out.write(r.value)
      }
    } catch (e) {
      log(`model failed: ${(e as Error).message}`)
    }
    if (ac.signal.aborted) return
    const check = text ? checkAnswer(text) : { ok: false, errors: ['empty'], blocks: 0 }
    if (!check.ok) {
      if (text) log(`answer replaced: ${check.errors.slice(0, 3).join(' | ')}`)
      source = 'rules'
      await out.write((text ? ASSIST_REPLACE : '') + fallbackAnswer(input, body.data.message))
    }
    log(`answered by ${source}`)
  })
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
