'use client'

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { MASKS, caseColorName, type Bom, type CheckResult, type Customization, type Enclosure, type Firmware, type Mask, type Netlist, type PartOption, type PartSelection, type Spec, type StageEvent, type StageId } from '@/lib/schemas'
import { Assembly } from './components/Assembly'
import { ChatEdit, type EditEntry } from './components/ChatEdit'
import { Assistant } from './components/Assistant'
import type { AssistAction } from '@/lib/openui/assist'
import { Customize } from './components/Customize'
import { GerberView } from './components/GerberView'
import { rememberDevice } from './components/MyDevices'
import { OrderPanel } from './components/OrderPanel'
import { SafeScene, loadScene } from './components/SafeScene'
import { Simulator } from './components/Simulator'
import type { PcbArtifact } from '@/lib/pipeline/stages/pcb'
import type { ExportArtifact } from '@/lib/pipeline/stages/export'
import { BoardDrawing, type CopperLayers } from './components/BoardDrawing'
import { PartCard } from './components/PartCard'
import { resolvedCustom } from '@/lib/enclosure/profile'
import { Logo } from './components/Logo'
import { Schematic } from './components/Schematic'
import { GOLDEN_PROMPTS } from './golden'
import { Examples, Preview, StudioNav } from './components/Studio'
import { ArrowRight, Box, CircuitBoard, Download, Layers, Network, Package, Play, Plus, Shuffle, Wrench } from 'lucide-react'


const STAGE_ORDER: StageId[] = ['spec', 'parts', 'netlist', 'pcb', 'enclosure', 'firmware', 'checks', 'bom', 'export']
const STAGE_LABEL: Record<StageId, string> = {
  spec: 'Spec', parts: 'Parts', netlist: 'Netlist', pcb: 'Board', enclosure: 'Case',
  firmware: 'Firmware', checks: 'Checks', bom: 'Bill of materials', export: 'Package',
}
const STAGE_DOING: Record<StageId, string> = {
  spec: 'Reading the request', parts: 'Choosing parts', netlist: 'Assigning pins and wiring nets', pcb: 'Placing and routing the board',
  enclosure: 'Shaping the case around the board', firmware: 'Writing the firmware', checks: 'Checking the design',
  bom: 'Pricing the parts', export: 'Packing the files',
}
const VIEWS = ['schematic', 'board', 'case', 'try', 'build'] as const
type View = (typeof VIEWS)[number]
const VIEW_LABEL: Record<View, string> = { schematic: 'Schematic', board: 'Board', case: 'Case', try: 'Try it', build: 'Build guide' }
/** Which view to show as each stage lands, while following the build. */
const FOLLOW: Partial<Record<StageId, View>> = { parts: 'schematic', netlist: 'schematic', pcb: 'board', enclosure: 'case' }
const VIEW_ICON = { schematic: Network, board: CircuitBoard, case: Box, try: Play, build: Wrench }
const DWELL_MS = 1800

type Status = 'idle' | 'running' | 'done' | 'failed' | 'skipped'
interface StageState { status: Status; ms?: number; cached?: boolean; provider?: string | null; note?: string }

interface Artifacts {
  spec: Spec | null; parts: PartSelection | null; netlist: Netlist | null; pcb: Omit<PcbArtifact, 'gerbers' | 'drill' | 'schematic_svg' | 'pick_place'> | null
  enclosure: Enclosure | null; firmware: Firmware | null; checks: CheckResult[] | null; bom: Bom | null; export: ExportArtifact | null
}

/** Any stored customization, old or partial, in its full shape. */
function normalizeCustom(c: unknown): Customization {
  const o = (c && typeof c === 'object' ? c : {}) as Partial<Customization>
  return { parts: o.parts ?? {}, parameters: o.parameters ?? {}, enclosure: o.enclosure ?? {}, board: o.board ?? {} }
}

/** "nexus:deepseek-v4p1-flash-1214-ultrafast" -> "DeepSeek Ultra-fast" */
function shortModel(provider: string) {
  const m = provider.split(':').pop() ?? provider
  const family = /deepseek/i.test(m) ? 'DeepSeek' : /glm/i.test(m) ? 'GLM' : /kimi/i.test(m) ? 'Kimi' : /qwen/i.test(m) ? 'Qwen' : /gpt/i.test(m) ? 'GPT' : /claude/i.test(m) ? 'Claude' : m
  return /ultrafast/i.test(m) ? `${family} Ultra-fast` : family
}
const readable = (id: string) =>
  id.split(' + ').map((t) => t.replace(/_/g, ' ')).join(' and ').replace(/\bco2\b/gi, 'CO2').replace(/\busb c\b/gi, 'USB-C').replace(/^mcu$/i, 'MCU')
const settingName = (key: string, unit: string) => {
  const parts = key.split('_')
  return readable(parts.length > 1 && parts.at(-1) === unit.trim().toLowerCase() ? parts.slice(0, -1).join('_') : key)
}

function useRun(projectId: string | null) {
  const [events, setEvents] = useState<StageEvent[]>([])
  const [disconnected, setDisconnected] = useState(false)
  useEffect(() => {
    setEvents([])
    setDisconnected(false)
    if (!projectId) return
    const es = new EventSource(`/api/projects/${projectId}/stream`)
    es.onerror = () => setDisconnected(true)
    es.onopen = () => {
      // Each connection replays the complete event log from the server.
      setDisconnected(false)
      setEvents([])
    }
    const onEvent = (msg: MessageEvent) => setEvents((prev) => [...prev, JSON.parse(msg.data) as StageEvent])
    for (const t of ['stage_started', 'stage_log', 'stage_completed', 'stage_skipped', 'stage_failed', 'check_result', 'run_finished'])
      es.addEventListener(t, onEvent)
    return () => es.close()
  }, [projectId])
  return { events, disconnected }
}

function derive(events: StageEvent[]) {
  const lastStart = events.map((e) => e.type === 'stage_started' && e.stage === 'spec').lastIndexOf(true)
  const evs = lastStart > 0 ? events.slice(lastStart) : events
  const stages = Object.fromEntries(STAGE_ORDER.map((s) => [s, { status: 'idle' } as StageState])) as Record<StageId, StageState>
  const logs: { stage: StageId; message: string }[] = []
  const checks: CheckResult[] = []
  const errors: { stage: StageId; error: string }[] = []
  const art: Artifacts = { spec: null, parts: null, netlist: null, pcb: null, enclosure: null, firmware: null, checks: null, bom: null, export: null }
  const done: StageId[] = []
  let finished: string | null = null
  for (const e of evs) {
    switch (e.type) {
      case 'stage_started': stages[e.stage] = { status: 'running' }; break
      case 'stage_log': logs.push(e); break
      case 'stage_completed':
        stages[e.stage] = { status: 'done', ms: e.duration_ms, cached: e.cached, provider: e.provider }
        ;(art as unknown as Record<string, unknown>)[e.stage] = e.artifact
        done.push(e.stage)
        break
      case 'stage_skipped': stages[e.stage] = { status: 'skipped', note: e.reason }; break
      case 'stage_failed': stages[e.stage] = { status: 'failed' }; errors.push(e); break
      case 'check_result': {
        // A finished background compile replaces the "compiling" check.
        const at = e.result.id === 'firmware.compile' ? checks.findIndex((c) => c.id === 'firmware.compile') : -1
        if (at >= 0) checks[at] = e.result
        else checks.push(e.result)
        break
      }
      case 'run_finished': finished = e.status; break
    }
  }
  const models = [...new Set(STAGE_ORDER.map((s) => stages[s].provider).filter((p): p is string => !!p && p.startsWith('nexus:')).map(shortModel))]
  return { stages, logs, checks, errors, art, finished, done, models }
}

function readUrl(): { p: string | null; view: View | null } {
  if (typeof window === 'undefined') return { p: null, view: null }
  const q = new URLSearchParams(window.location.search)
  const v = q.get('view') as View | null
  const id = q.get('p')
  return { p: id && /^[a-f0-9]{8}$/.test(id) ? id : null, view: v && VIEWS.includes(v) ? v : null }
}
function writeUrl(p: string | null, view: View) {
  const s = p ? `?p=${p}&view=${view}` : ''
  window.history.replaceState(null, '', s || window.location.pathname)
}

export default function Home() {
  const [prompt, setPrompt] = useState('')
  const [projectId, setProjectId] = useState<string | null>(null)
  const [missing, setMissing] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [fieldError, setFieldError] = useState<string | null>(null)
  const [view, setView] = useState<View>('schematic')
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [custom, setCustom] = useState<Customization | null>(null)
  const [edits, setEdits] = useState<EditEntry[]>([])
  const following = useRef(true)
  const followed = useRef(0)
  const showAt = useRef(0)
  const [answering, setAnswering] = useState(false)
  const followTimers = useRef(new Set<number>())
  function stopFollowing() {
    following.current = false
    for (const timer of followTimers.current) window.clearTimeout(timer)
    followTimers.current.clear()
  }
  useEffect(() => {
    const timers = followTimers.current
    return () => { for (const timer of timers) window.clearTimeout(timer); timers.clear() }
  }, [projectId])
  const { events, disconnected } = useRun(projectId)
  const run = useMemo(() => derive(events), [events])
  const promptRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const { p, view } = readUrl()
    if (p) setProjectId(p)
    if (view) { setView(view); following.current = false }
  }, [])
  useEffect(() => writeUrl(projectId, view), [projectId, view])
  // A healthy load clears the one-time stale-deploy reload guard.
  useEffect(() => {
    const t = window.setTimeout(() => { try { sessionStorage.removeItem('pf-reloaded') } catch { /* storage blocked */ } }, 5000)
    return () => window.clearTimeout(t)
  }, [])
  // Fetch the 3D viewer early; a failure here is handled where the viewer mounts.
  useEffect(() => { if (projectId) loadScene().catch(() => {}) }, [projectId])
  // The project's saved customization and prompt (for reloads and shared links).
  const loadProject = (id: string, signal?: AbortSignal) =>
    fetch(`/api/projects/${id}`, { signal }).then(r => {
      if (!r.ok) throw Error('Project unavailable')
      return r.json()
    }).then((p) => {
      if (!p || signal?.aborted) return
      rememberDevice(id)
      setCustom(normalizeCustom(p.custom))
      setEdits(p.edits ?? [])
      setPrompt((cur) => cur || p.prompt)
    }).catch(() => { if (signal && !signal.aborted) setMissing(true) })
  useEffect(() => {
    setMissing(false)
    if (!projectId) { setCustom(null); setEdits([]); return }
    const controller = new AbortController()
    void loadProject(projectId, controller.signal)
    return () => controller.abort()
  }, [projectId])

  function onEdited(e: EditEntry) {
    setEdits((cur) => [...cur, e])
    if (projectId) void loadProject(projectId)
    following.current = true
    followed.current = 0
    showAt.current = 0
  }

  async function applyCustom(next: Customization) {
    if (!projectId) return
    const res = await fetch(`/api/projects/${projectId}/customize`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ custom: next }) })
    const body = await res.json()
    if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`)
    setCustom(normalizeCustom(body.custom))
    // Direct edits should show what changed without replaying unrelated views.
    stopFollowing()
    if (JSON.stringify(next.enclosure) !== JSON.stringify(custom?.enclosure ?? {})) setView('case')
    else if (JSON.stringify(next.board) !== JSON.stringify(custom?.board ?? {}) || JSON.stringify(next.parts) !== JSON.stringify(custom?.parts ?? {})) setView('board')
  }

  /** One change from the design assistant: a customization, or a spec edit in words. */
  async function assistAction(a: AssistAction) {
    if (!projectId) return
    if (a.type === 'pf_edit') {
      const res = await fetch(`/api/projects/${projectId}/edit`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: a.params.instruction }) })
      const body = await res.json()
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`)
      onEdited({ message: a.params.instruction, changes: body.changes ?? [], diff: body.diff ?? [], at: Date.now() })
      return
    }
    const c: Customization = custom ?? { parts: {}, parameters: {}, enclosure: {}, board: {} }
    await applyCustom(
      a.type === 'pf_part' ? { ...c, parts: { ...c.parts, [a.params.role]: a.params.id } }
      : a.type === 'pf_param' ? { ...c, parameters: { ...c.parameters, [a.params.key]: a.params.value } }
      : a.type === 'pf_mask' ? { ...c, board: { ...c.board, mask: a.params.mask } }
      : { ...c, enclosure: { ...c.enclosure, ...(a.type === 'pf_shape' ? { shape: a.params.shape } : a.type === 'pf_color' ? { color: a.params.color } : { finish: a.params.finish }) } },
    )
  }

  // Follow the build, holding each view long enough to be seen, until the user picks one.
  useEffect(() => {
    if (run.done.length < followed.current) followed.current = 0
    const fresh = run.done.slice(followed.current)
    followed.current = run.done.length
    if (!following.current) return
    let last: View | null = null
    for (const stage of fresh) {
      const next = FOLLOW[stage]
      if (!next || next === last) continue
      last = next
      const at = Math.max(Date.now(), showAt.current + DWELL_MS)
      showAt.current = at
      const timer = window.setTimeout(() => {
        followTimers.current.delete(timer)
        if (following.current) setView(next)
      }, at - Date.now())
      followTimers.current.add(timer)
    }
  }, [run.done])

  async function generate(text = prompt) {
    if (submitting) return
    if (text.trim().length > 2000) {
      setFieldError('Use 2,000 characters or fewer.')
      promptRef.current?.focus()
      return
    }
    if (text.trim().length < 10) {
      setFieldError('Describe your device in at least 10 characters.')
      promptRef.current?.focus()
      return
    }
    setFieldError(null)
    setSubmitting(true)
    setError(null)
    setAnswers({})
    try {
      const res = await fetch('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: text }) })
      const body = await res.json()
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`)
      following.current = true
      followed.current = 0
      showAt.current = 0
      setView('schematic')
      if (!/^[0-9a-f]{8}$/.test(body.project_id)) throw Error('Could not open this design. Please try again.')
      setProjectId(body.project_id)
      window.scrollTo({ top: 0 })
    } catch (e) {
      setError(e instanceof TypeError || e instanceof SyntaxError ? 'Could not reach the studio. Check your connection and try again.' : (e as Error).message)
    } finally {
      setSubmitting(false)
    }
  }

  async function sendAnswers() {
    if (!projectId || answering) return
    setError(null)
    setAnswering(true)
    try {
      const res = await fetch(`/api/projects/${projectId}/answer`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answers }) })
      if (!res.ok) throw Error()
      following.current = true
    } catch {
      setError('Could not save your answers. Please try again.')
    } finally { setAnswering(false) }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    generate()
  }

  function choosePrompt(text: string) {
    setPrompt(text)
    setFieldError(null)
    setError(null)
    promptRef.current?.focus({ preventScroll: true })
    promptRef.current?.scrollIntoView({ block: 'nearest' })
  }

  function newDevice() {
    setError(null)
    setAnswers({})
    setFieldError(null)
    window.scrollTo({ top: 0 })
    setProjectId(null)
    setPrompt('')
    following.current = true
    window.history.replaceState(null, '', window.location.pathname)
  }

  const a = run.art
  const running = projectId !== null && !missing && (run.finished === null || disconnected)
  // A rebuild clears the stage artifacts for a moment; keep the last spec and part options so the
  // assistant and chat stay mounted (and keep their answers) through it.
  const kept = useRef<{ id: string | null; spec: Spec | null; options: PartOption[] }>({ id: null, spec: null, options: [] })
  if (kept.current.id !== projectId) kept.current = { id: projectId, spec: null, options: [] }
  if (a.spec) kept.current.spec = a.spec
  if (a.parts?.options) kept.current.options = a.parts.options
  const keptSpec = kept.current.spec
  const caseHex = custom?.enclosure?.color ?? a.enclosure?.params?.color ?? 'black'
  const finish = custom?.enclosure?.finish ?? a.enclosure?.params?.finish ?? 'matte'
  const maskHex = MASKS[(custom?.board?.mask ?? 'green') as Mask] ?? MASKS.green
  const busy = submitting || running

  return (
    <>
      <header className="top">
        <div className="container top__inner">
          <a href="/" className="top__home" aria-label="ProtoForge home" onClick={(e) => { e.preventDefault(); newDevice() }}><Logo /></a>
          {!projectId && <StudioNav onStart={() => promptRef.current?.focus()} onOpen={id => {
            setPrompt('')
            following.current = false
            setView('case')
            setProjectId(id)
            window.scrollTo({ top: 0 })
          }} />}
          {projectId && (
            <div className="top__end">
              <button type="button" className="btn btn--ghost btn--sm" onClick={newDevice}><Plus size={16}/>New device</button>
              {a.export
                ? <a className="btn btn--primary btn--sm" href={`/api/projects/${projectId}/export.zip`} download><Download size={15}/>Download<span className="package-word"> package</span></a>
                : <button type="button" className="btn btn--primary btn--sm" disabled aria-busy={running}>{missing || run.finished === 'failed' || run.finished === 'ok' ? 'No package' : run.finished === 'needs_input' ? 'Waiting' : 'Building'}</button>}
            </div>
          )}
        </div>
      </header>

      {!projectId ? (
        <main className="landing container">
          <div className="hero">
            <section className="landing__panel" aria-labelledby="hero-h">
              <p className="eyebrow"><span/>AI Hardware Studio</p>
              <h1 id="hero-h">From idea to<br/>hardware<span>.</span></h1>
              <p className="lead">Describe a device and get a circuit board, printable case and firmware. Customize it, then order it built.</p>
              <form className="ask" onSubmit={onSubmit} noValidate>
                <label htmlFor="prompt" className="visually-hidden">Describe the device</label>
                <textarea
                  id="prompt" name="prompt" ref={promptRef} value={prompt} rows={3} className="ask__input"
                  onChange={(e) => { setPrompt(e.target.value); if (error) setError(null); if (fieldError) setFieldError(null) }}
                  onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) { e.preventDefault(); void generate() } }}
                  placeholder="Describe what you want to build…"
                  aria-invalid={fieldError ? 'true' : undefined} aria-describedby="prompt-help" aria-required="true"
                />
                <div className="ask__row">
                  <button type="button" className="nav-action" disabled={busy} onClick={() => {
                    const ideas = GOLDEN_PROMPTS.filter(item => item.prompt !== prompt)
                    choosePrompt(ideas[Math.floor(Math.random() * ideas.length)].prompt)
                  }}><Shuffle size={16}/>Surprise me</button>
                  <button type="submit" className="btn build-btn" disabled={busy} aria-busy={submitting}>{submitting ? 'Starting…' : 'Build device'}<ArrowRight size={17}/></button>
                </div>
                <p id="prompt-help" className={fieldError || error ? 'help help--error' : 'visually-hidden'} role="status">{fieldError || error || 'Use 10 to 2,000 characters. Press Control or Command and Enter to build.'}</p>
              </form>
            </section>
            <Preview />
          </div>
          <Examples onChoose={choosePrompt} disabled={busy}/>
        </main>
      ) : missing ? (
        <main className="crash"><div>
          <h1>Device unavailable</h1>
          <p>Check the link or your connection, then try again.</p>
          <div className="crash__actions"><button className="btn btn--primary" onClick={() => window.location.reload()}>Retry</button>
          <button className="btn btn--ghost" onClick={newDevice}>Back to studio</button></div>
        </div></main>
      ) : (
        <main className="ws container">
          <Progress run={run} />
          {disconnected && <div className="stream-notice" role="status">Live updates paused. Check your connection.
            <button type="button" className="btn btn--sm btn--ghost" onClick={() => window.location.reload()}>Reconnect</button>
          </div>}

          {error && <p className="help help--error" role="alert">{error}</p>}
          <div className="ws__grid">
            <section className="canvas" aria-label="Design">
              <div className="canvas__tools">
                <div className="seg" role="tablist" aria-label="View">
                  {VIEWS.map((v) => {
                    const Icon = VIEW_ICON[v]
                    return (
                      <button key={v} type="button" role="tab" aria-selected={view === v} className="seg__btn"
                        onClick={() => { stopFollowing(); setView(v) }}><Icon size={16}/>{VIEW_LABEL[v]}</button>
                    )
                  })}
                </div>
              </div>

              {run.errors.map((e) => (
                <div key={e.stage} className="notice notice--error" role="alert">
                  <p className="notice__title">{STAGE_LABEL[e.stage]} stopped</p>
                  <pre className="notice__detail">{/LLM_MODE=replay|no LLM provider configured/.test(e.error) ? 'The design model is offline. Start a new device with one of the built-in examples, or retry once the model is available.' : e.error}</pre>
                  <button type="button" className="btn btn--ghost btn--sm" onClick={() => generate(prompt || a.spec?.summary || '')} disabled={busy}>Try again</button>
                </div>
              ))}

              {view === 'schematic' && (a.parts ? <Schematic selection={a.parts} netlist={a.netlist} /> : <Wait stage={run.stages.parts.status} doing="Choosing parts" />)}
              {view === 'board' && (a.pcb ? <BoardViews pcb={a.pcb} maskHex={maskHex} projectId={projectId} netlist={a.netlist} selection={a.parts} bom={a.bom} busy={running} thickness={custom?.board?.thickness ?? 1.6}
                onSwap={a.parts?.options ? (role, id) => applyCustom({ ...(custom ?? { parts: {}, parameters: {}, enclosure: {}, board: {} }), parts: { ...(custom?.parts ?? {}), [role]: id } }) : null} /> : <Wait stage={run.stages.pcb.status} doing="Placing and routing the board" />)}
              {view === 'case' && (a.enclosure && a.pcb ? <CaseView pcb={a.pcb} enclosure={a.enclosure} caseHex={caseHex} finish={finish} maskHex={maskHex} /> : <Wait stage={run.stages.enclosure.status} doing="Shaping the case" />)}
              {view === 'try' && (a.firmware?.sim && a.spec ? <Simulator key={`${projectId}-${a.firmware.files[0]?.content.length}`} fw={a.firmware} spec={a.spec} /> : <Wait stage={run.stages.firmware.status} doing="Writing the firmware" />)}
              {view === 'build' && (a.spec && a.netlist && a.pcb && a.enclosure
                ? <Assembly spec={a.spec} netlist={a.netlist} pcb={a.pcb} enclosure={a.enclosure} firmware={a.firmware} caseHex={caseHex} maskHex={maskHex} mask={custom?.board?.mask ?? 'green'} />
                : <Wait stage={run.stages.enclosure.status} doing="Shaping the case" />)}
            </section>

            <Inspector run={run} blocking={run.finished === 'needs_input' ? a.spec?.open_questions.filter((q) => q.blocking) ?? [] : []}
              answers={answers} setAnswers={setAnswers} sendAnswers={sendAnswers} answering={answering}
              chat={keptSpec ? <>
                <Assistant projectId={projectId} form={keptSpec.form_factor} options={kept.current.options} params={keptSpec.parameters}
                  custom={resolvedCustom(custom ?? { parts: {}, parameters: {}, enclosure: {}, board: {} }, a.enclosure?.params)} shape={a.enclosure?.params.shape ?? custom?.enclosure?.shape ?? 'box'} busy={running || !kept.current.options.length} onAction={assistAction} />
                <ChatEdit projectId={projectId} edits={edits} busy={running} onDone={onEdited} form={keptSpec.form_factor} />
              </> : null}
              order={keptSpec ? <OrderPanel projectId={projectId} name={keptSpec.name} ready={!disconnected && run.finished === 'ok' && !!a.export && !!a.bom} /> : null}
              customize={a.parts?.options && a.spec
                ? <Customize options={a.parts.options} spec={a.spec} builtCase={a.enclosure?.params} applied={custom} busy={running} onApply={applyCustom} />
                : null} />
          </div>
        </main>
      )}
    </>
  )
}

function Progress({ run }: { run: ReturnType<typeof derive> }) {
  const current = STAGE_ORDER.find((s) => run.stages[s].status === 'running')
  const failed = STAGE_ORDER.find((s) => run.stages[s].status === 'failed')
  const doneCount = STAGE_ORDER.filter((s) => run.stages[s].status === 'done').length
  const label = failed ? `${STAGE_LABEL[failed]} stopped`
    : run.finished === 'failed' ? 'Stopped early: read the notes'
    : run.finished === 'needs_input' ? 'Waiting for your answer'
    : run.finished ? (run.art.export ? 'Package ready' : 'Partial design')
    : current ? STAGE_DOING[current] : 'Starting'
  return (
    <div className="progress" data-ready={run.finished === 'ok' && !!run.art.export}>
      <ol className="progress__ticks" aria-label={`${doneCount} of 9 stages done`}>
        {STAGE_ORDER.map((s) => (
          <li key={s} data-status={run.stages[s].status} title={`${STAGE_LABEL[s]}${run.stages[s].note ? `: ${run.stages[s].note}` : ''}`}>
            <span className="visually-hidden">{STAGE_LABEL[s]}: {run.stages[s].status}</span>
          </li>
        ))}
      </ol>
      <p className="progress__label" aria-live="polite">{label}</p>
    </div>
  )
}

function Wait({ stage, doing }: { stage: Status; doing: string }) {
  return (
    <div className="view__wait">
      {stage === 'running' ? <><span className="pulse" aria-hidden="true" />{doing}</> : stage === 'failed' || stage === 'skipped' ? 'Not built on this run' : 'Comes next'}
    </div>
  )
}

function BoardViews({ pcb, maskHex, projectId, netlist, selection, bom, busy, thickness, onSwap }: {
  pcb: NonNullable<Artifacts['pcb']>; maskHex: string; projectId: string
  netlist: Netlist | null; selection: PartSelection | null; bom: Bom | null; busy: boolean; thickness: number
  onSwap: ((role: string, id: string | null) => Promise<void>) | null
}) {
  const [mode, setMode] = useState<'drawing' | 'copper' | 'gerbers' | '3d'>('drawing')
  const [picked, setPicked] = useState<string | null>(null)
  const [layers, setLayers] = useState<CopperLayers>('both')
  // A part that a rebuild removed has no card.
  useEffect(() => { if (picked && !pcb.board.components.some((c) => c.ref === picked)) setPicked(null) }, [pcb, picked])
  const pick = (ref: string) => setPicked((cur) => (cur === ref ? null : ref))
  return (
    <div className="view">
      <div className="view__sub seg" role="group" aria-label="Board view">
        {(['drawing', 'copper', 'gerbers', '3d'] as const).map((m) => (
          <button key={m} type="button" className="seg__btn" aria-pressed={mode === m} onClick={() => setMode(m)}>{m === 'drawing' ? 'Drawing' : m === 'copper' ? 'Copper' : m === 'gerbers' ? 'Gerbers' : '3D'}</button>
        ))}
      </div>
      {mode === 'gerbers' && <GerberView projectId={projectId} />}
      {mode === 'drawing' && pcb.copper && (
        <div className="seg seg--small view__layers" role="radiogroup" aria-label="Copper layers">
          {([['both', 'Both layers'], ['top', 'Top'], ['bottom', 'Bottom'], ['none', 'Parts only']] as const).map(([v, l]) => (
            <button key={v} type="button" role="radio" aria-checked={layers === v} className="seg__btn" onClick={() => setLayers(v)}>{l}</button>
          ))}
        </div>
      )}
      {mode === 'drawing' && <BoardDrawing board={pcb.board} copper={pcb.copper} layers={layers} thickness={thickness} selected={picked} onSelect={pick} />}
      {mode === 'copper' && <div className="copper" role="img" aria-label="Routed copper: top layer red, bottom layer blue" dangerouslySetInnerHTML={{ __html: scalable(pcb.pcb_svg) }} />}
      {mode === '3d' && <div className="scene"><SafeScene board={pcb.board} copper={pcb.copper} mode="board" maskColor={maskHex} highlight={picked ? [picked] : undefined} onPick={pick} /></div>}
      {(mode === 'drawing' || mode === '3d') && (picked
        ? <PartCard refDes={picked} netlist={netlist} selection={selection} bom={bom} busy={busy} onSwap={onSwap} onClose={() => setPicked(null)} />
        : <p className="view__hint">Click any part to see what it is and what can replace it.</p>)}
      <p className="view__caption">
        <span className="dim">{pcb.board.outline.width} x {pcb.board.outline.height} mm</span> two-layer board, <span className="num">{pcb.traces}</span> traces{pcb.copper ? <>, <span className="num">{pcb.copper.vias.length}</span> vias</> : null}, {pcb.routed ? 'every connection routed' : pcb.route_note}
      </p>
    </div>
  )
}

const SHAPE_CAPTION: Record<string, string> = {
  mouse: 'mouse shell with click panels', rounded: 'rounded case with a domed lid', pebble: 'pebble-shaped shell', puck: 'round puck with a domed top', capsule: 'capsule-shaped shell', box: 'box case',
}

function CaseView({ pcb, enclosure, caseHex, finish, maskHex }: { pcb: NonNullable<Artifacts['pcb']>; enclosure: Enclosure; caseHex: string; finish: string; maskHex: string }) {
  const [explode, setExplode] = useState(0)
  const [lid, setLid] = useState(true)
  const [powered, setPowered] = useState(true)
  const diffuser = enclosure.params.profile === 'lamp' && enclosure.params.shape === 'puck'
  return (
    <div className="view">
      <div className="view__sub view__sub--row">
        <label className="range">
          <Layers size={15}/><span>Explode</span>
          <input type="range" min={0} max={1} step={0.01} value={explode} onChange={(e) => setExplode(+e.target.value)} aria-label="Pull the case apart" />
          <span className="num">{Math.round(explode * 100)}%</span>
        </label>
        {diffuser && lid && <button type="button" className="btn btn--ghost btn--sm" aria-pressed={powered} onClick={() => setPowered(!powered)}>{powered ? 'Light off' : 'Light on'}</button>}
        <button type="button" className="btn btn--ghost btn--sm" aria-pressed={lid} onClick={() => setLid(!lid)}>{lid ? 'Hide lid' : 'Show lid'}</button>
      </div>
      <div className="scene scene--case"><SafeScene board={pcb.board} enclosure={enclosure} mode="case" explode={explode} showLid={lid} powered={powered} caseColor={caseHex} finish={finish} maskColor={maskHex}
          files={<p className="view__files"><a href={`/api/blobs/${enclosure.files.base_stl}`} download="enclosure_base.stl">Download base STL</a> <a href={`/api/blobs/${enclosure.files.lid_stl}`} download="enclosure_lid.stl">Download lid STL</a></p>} /></div>
      <p className="view__caption">
        <span className="dim">{enclosure.outer.l.toFixed(0)} x {enclosure.outer.w.toFixed(0)} x {enclosure.outer.h.toFixed(1)} mm</span> {pcb.board.layout === 'keyboard' ? 'keyboard case, the lid is the 1.5 mm switch plate' : SHAPE_CAPTION[enclosure.params.shape] ?? 'case'}, {caseColorName(enclosure.params.color)} {enclosure.params.finish ?? 'matte'} base and {enclosure.params.fit} snap-fit {pcb.board.layout === 'keyboard' ? 'plate' : 'lid'}, {enclosure.params.wall} mm walls, {enclosure.cutouts.length} openings.{' '}
        {diffuser && 'Use translucent filament for the diffuser. '}
        {enclosure.params.profile && enclosure.cutouts.some(c => c.kind === 'display_window') && 'Screen shows sample data. '}
        {enclosure.params.profile === 'plant' && 'Probe and pump connect externally. '}
        <a href={`/api/blobs/${enclosure.files.base_stl}`} download="enclosure_base.stl">Base STL</a>{' '}
        <a href={`/api/blobs/${enclosure.files.lid_stl}`} download="enclosure_lid.stl">{pcb.board.layout === 'keyboard' ? 'Plate STL' : 'Lid STL'}</a>
        {enclosure.files.trim_stl && <>{' '}<a href={`/api/blobs/${enclosure.files.trim_stl}`} download="enclosure_trim.stl">Bezel STL</a></>}
        {enclosure.files.parts_stl && <>{' '}<a href={`/api/blobs/${enclosure.files.parts_stl}`} download="enclosure_parts.stl">Small parts STL</a></>}
      </p>
    </div>
  )
}

/** Give the generated SVG a viewBox so it scales to its container. */
function scalable(svg: string) {
  if (/viewBox=/.test(svg.slice(0, 400))) return svg
  const m = svg.match(/<svg[^>]*\bwidth="([\d.]+)"[^>]*\bheight="([\d.]+)"/)
  return m ? svg.replace('<svg', `<svg viewBox="0 0 ${m[1]} ${m[2]}" preserveAspectRatio="xMidYMid meet"`) : svg
}

function Inspector({ run, blocking, answers, setAnswers, sendAnswers, answering, customize, chat, order }: {
  run: ReturnType<typeof derive>
  customize: React.ReactNode
  chat: React.ReactNode
  order: React.ReactNode
  blocking: Spec['open_questions']
  answers: Record<string, string>
  setAnswers: (a: Record<string, string>) => void
  answering: boolean
  sendAnswers: () => void
}) {
  const a = run.art
  const open = run.checks.filter((c) => !c.passed && c.severity !== 'info')
  const passed = run.checks.filter((c) => c.passed).length
  const inspector = useRef<HTMLElement>(null)
  const [panel, setPanel] = useState<'Design' | 'Details' | 'Order'>('Design')
  const [tier, setTier] = useState(0)
  const bought = a.spec?.bought_modules ?? []
  const reviewCount = open.length + bought.length
  function showPanel(next: typeof panel) {
    setPanel(next)
    inspector.current?.scrollTo({ top: 0 })
  }
  return (
    <aside ref={inspector} className="inspect" aria-label="Device">
      {a.spec ? (
        <header className="inspect__head">
          <h1 className="inspect__name">{a.spec.name}</h1>
          <p className="inspect__summary">{a.spec.summary}</p>
        </header>
      ) : (
        run.finished === 'failed' ? <div className="inspect__head"><h1 className="inspect__name">Build paused</h1><p className="inspect__summary">Try again or start with a different description.</p></div> :
        <div className="inspect__head" aria-busy="true"><span className="skel skel--title" /><span className="skel" /><span className="skel skel--short" /></div>
      )}

      {blocking.length > 0 && (
        <section className="questions" aria-labelledby="q-h">
          <h2 id="q-h">{blocking.length === 1 ? 'One answer first' : 'Two answers first'}</h2>
          {blocking.map((q, i) => (
            <div key={q.question}>
              <label htmlFor={`q-${i}`} className="field-label">{q.question}</label>
              <input id={`q-${i}`} name={`q-${i}`} className="input" placeholder={q.default_answer} value={answers[q.question] ?? ''}
                onChange={(e) => setAnswers({ ...answers, [q.question]: e.target.value })} />
            </div>
          ))}
          <button type="button" onClick={sendAnswers} disabled={answering} className="btn btn--primary btn--sm">{answering ? 'Saving…' : 'Continue'}</button>
        </section>
      )}

      {(run.finished !== 'failed' || a.spec) && <>
        <div className="seg inspector-tabs" role="group" aria-label="Inspector">
          {(['Design','Details','Order'] as const).map(name => <button key={name} type="button" className="seg__btn" aria-pressed={panel === name}
            onClick={() => showPanel(name)}>{name === 'Order' && <Package size={14}/>}{name}</button>)}
        </div>
        <div className="inspect-section" hidden={panel !== 'Design'}>
          {chat}
          {customize}
        </div>
        <div className="inspect-section" hidden={panel !== 'Order'}>
          {reviewCount > 0 && <button type="button" className="review-button" onClick={() => showPanel('Details')}>
            Review checks and parts before ordering <ArrowRight size={15}/>
          </button>}
          {order ?? <p className="quiet">Ordering opens when the design is ready.</p>}
        </div>
        <div className="inspect-section" hidden={panel !== 'Details'}>
          <dl className="figures">
            <div><dt>Board</dt><dd>{a.pcb ? <span className="num">{a.pcb.board.outline.width} x {a.pcb.board.outline.height} mm</span> : <span className="skel skel--inline" />}</dd></div>
            <div><dt>Case</dt><dd>{a.enclosure ? <span className="num">{a.enclosure.outer.l.toFixed(0)} x {a.enclosure.outer.w.toFixed(0)} x {a.enclosure.outer.h.toFixed(0)} mm</span> : <span className="skel skel--inline" />}</dd></div>
            <div><dt>Parts</dt><dd>{a.parts ? <span className="num">{a.parts.parts.length}</span> : <span className="skel skel--inline" />}</dd></div>
            <div><dt>Cost per unit</dt><dd>{a.bom ? <span className="num">${(a.bom.tiers?.[0]?.per_unit_usd ?? a.bom.grand_total_usd).toFixed(2)}</span> : <span className="skel skel--inline" />}</dd></div>
            <div><dt>Checks</dt><dd>{a.checks ? <><span className="num">{passed}</span> pass{open.length ? <>, <span className="num">{open.length}</span> to read</> : ''}</> : <span className="skel skel--inline" />}</dd></div>
          </dl>
          {run.models.length > 0 && <p className="inspect__credit">Designed with Fireworks Nexus, served by {run.models.join(' and ')}</p>}

          {(bought.length > 0 || (a.parts?.unmet.length ?? 0) > 0) && (
            <section className="scope" aria-labelledby="scope-h">
              <h2 id="scope-h" className="scope__title">What this build covers</h2>
              {bought.length > 0 && <>
                <p className="scope__lead">Designed here: the control board, its parts, case and firmware. Bought ready-made:</p>
                <ul className="scope__list">{bought.map((m) => <li key={m.name}><span className="scope__name">{m.name}</span><span className="scope__why">{m.purpose}. {m.why_bought}</span></li>)}</ul>
              </>}
              {a.parts?.unmet.map((u) => <p key={u.requirement} className="scope__gap">Not covered yet: {readable(u.requirement)}. {u.reason}. Everything else is built.</p>)}
            </section>
          )}

          {a.parts && (
            <details className="fold" open>
              <summary>Parts <span className="num quiet">{a.parts.parts.length}</span></summary>
              <ul className="partlist">
                {a.parts.parts.filter((p) => !p.parent).map((p) => (
                  <li key={p.ref}>
                    <span className="partlist__ref num">{p.ref}</span>
                    <span className="partlist__name">{readable(p.role)}<span className="partlist__by">{p.source === 'llm' ? 'picked by the model' : 'required'}</span></span>
                    <span className="partlist__why">{p.rationale}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}

          {open.length > 0 && (
            <details className="fold" open>
              <summary>To read before ordering <span className="num quiet">{open.length}</span></summary>
              <ul className="checklist">
                {open.map((c, i) => <li key={i} data-severity={c.severity}><p>{c.message}</p>{c.fix_suggestion && <p className="checklist__fix">{c.fix_suggestion}</p>}</li>)}
              </ul>
            </details>
          )}

          {a.firmware && <FirmwareFold fw={a.firmware} />}

          {a.bom && (
            <details className="fold">
              <summary>Bill of materials <span className="num quiet">${a.bom.parts_total_usd.toFixed(2)}</span></summary>
              {a.bom.tiers && (
                <div className="tiers">
                  <div className="seg seg--small" role="radiogroup" aria-label="Build quantity">
                    {a.bom.tiers.map((t, i) => <button key={t.qty} type="button" role="radio" aria-checked={tier === i} className="seg__btn" onClick={() => setTier(i)}>{t.qty} {t.qty === 1 ? 'unit' : 'units'}</button>)}
                  </div>
                  {(() => { const t = a.bom.tiers![tier] ?? a.bom.tiers![0]; return (
                    <dl className="tiers__figs">
                      <div><dt>Per unit</dt><dd className="num">${t.per_unit_usd.toFixed(2)}</dd></div>
                      <div><dt>Parts</dt><dd className="num">${t.parts_usd.toFixed(2)}</dd></div>
                      <div><dt>Boards</dt><dd className="num">${t.pcb_usd.toFixed(2)}</dd></div>
                      <div><dt>Case and hardware</dt><dd className="num">${t.print_usd.toFixed(2)}</dd></div>
                      <div><dt>Total</dt><dd className="num">${t.total_usd.toFixed(2)}</dd></div>
                    </dl>
                  ) })()}
                </div>
              )}
              <table className="mini">
                <tbody>
                  {a.bom.lines.map((l) => (
                    <tr key={l.catalog_id}><th scope="row">{l.refs.join(', ')}</th><td>{l.mpn}</td><td className="num">${l.line_usd.toFixed(2)}</td></tr>
                  ))}
                </tbody>
              </table>
              {(a.bom.bought?.length ?? 0) > 0 && <p className="fold__note">Not included, bought separately: {a.bom.bought!.map((b) => b.name).join('; ')}.</p>}
              <p className="fold__note">{a.bom.note}</p>
            </details>
          )}

          {a.spec && (
            <details className="fold">
              <summary>Spec</summary>
              {a.spec.parameters.length > 0 && (
                <dl className="settings">{a.spec.parameters.map((p) => <div key={p.key}><dt>{settingName(p.key, p.unit)}</dt><dd className="num">{p.value} {p.unit}</dd></div>)}</dl>
              )}
              <ul className="plain">{a.spec.functions.map((f) => <li key={f.id}>{readable(f.id)}</li>)}</ul>
              {a.spec.assumptions.length > 0 && <><p className="fold__label">Assumed</p><ul className="plain">{a.spec.assumptions.map((x) => <li key={x}>{x}</li>)}</ul></>}
            </details>
          )}

          {a.checks && (
            <details className="fold">
              <summary>All checks <span className="num quiet">{run.checks.length}</span></summary>
              <ul className="checklist">{run.checks.map((c, i) => <li key={i} data-severity={c.passed ? 'pass' : c.severity}><p>{c.message}</p></li>)}</ul>
            </details>
          )}

          {run.logs.length > 0 && (
            <details className="fold">
              <summary>Run log</summary>
              <ol className="log">{run.logs.map((l, i) => <li key={i}><span className="log__stage">{l.stage}</span><code>{l.message}</code></li>)}</ol>
            </details>
          )}
        </div>
      </>}
    </aside>
  )
}

function FirmwareFold({ fw }: { fw: Firmware }) {
  const [file, setFile] = useState(0)
  const f = fw.files[Math.min(file, fw.files.length - 1)]
  return (
    <details className="fold">
      <summary>Firmware <span className="quiet">{fw.compile.ok ? `compiles${fw.compile.size ? `, ${fw.compile.size.split(',')[0]}` : ''}` : fw.compile.status === 'pending' ? 'compiling' : fw.compile.status === 'failed' ? 'does not compile' : 'not compiled here'}</span></summary>
      <div className="seg seg--small" role="tablist" aria-label="Firmware files">
        {fw.files.map((x, i) => <button key={x.path} type="button" role="tab" aria-selected={i === file} className="seg__btn" onClick={() => setFile(i)}>{x.path.split('/').pop()}</button>)}
      </div>
      <pre className="code"><code>{f.content}</code></pre>
    </details>
  )
}
