'use client'

import dynamic from 'next/dynamic'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import type { Bom, CheckResult, Enclosure, Firmware, Netlist, PartSelection, Spec, StageEvent, StageId } from '@/lib/schemas'
import type { PcbArtifact } from '@/lib/pipeline/stages/pcb'
import type { ExportArtifact } from '@/lib/pipeline/stages/export'
import { Schematic } from './components/Schematic'
import { GOLDEN_PROMPTS } from './golden'

const loadScene = () => import('./components/Scene3D')
const Scene3D = dynamic(loadScene, { ssr: false, loading: () => <div className="scene__loading">Loading the 3D view</div> })

const STAGE_LABELS: Record<StageId, string> = {
  spec: 'Spec', parts: 'Parts', netlist: 'Netlist', pcb: 'PCB', enclosure: 'Enclosure',
  firmware: 'Firmware', checks: 'Checks', bom: 'BOM', export: 'Export',
}
const STAGE_ORDER = Object.keys(STAGE_LABELS) as StageId[]
const TABS = ['schematic', 'board', 'case', 'firmware', 'bom', 'spec', 'checks', 'log'] as const
type Tab = (typeof TABS)[number]
const TAB_LABELS: Record<Tab, string> = {
  schematic: 'Schematic', board: 'Board', case: 'Case', firmware: 'Firmware', bom: 'BOM', spec: 'Spec', checks: 'Checks', log: 'Log',
}
/** Where to look when a stage finishes, while the view is following the build. */
const FOLLOW: Partial<Record<StageId, Tab>> = { spec: 'spec', parts: 'schematic', netlist: 'schematic', pcb: 'board', enclosure: 'case' }
/** Each visual stays on screen at least this long while following, so fast stages are still seen. */
const DWELL_MS = 1600

type Status = 'idle' | 'running' | 'done' | 'failed' | 'skipped'
interface StageState { status: Status; ms?: number; cached?: boolean; provider?: string | null; note?: string }

const STATUS_WORD: Record<Status, string> = {
  idle: 'Waiting', running: 'Running', done: 'Done', failed: 'Failed', skipped: 'Skipped',
}

/** "nexus:deepseek-v4p1-flash-1214-ultrafast" -> "DeepSeek Ultra-fast" */
function shortModel(provider: string) {
  const m = provider.split(':').pop() ?? provider
  const family = /deepseek/i.test(m) ? 'DeepSeek' : /glm/i.test(m) ? 'GLM' : /kimi/i.test(m) ? 'Kimi' : /qwen/i.test(m) ? 'Qwen' : /gpt/i.test(m) ? 'GPT' : /claude/i.test(m) ? 'Claude' : m
  return /ultrafast/i.test(m) ? `${family} Ultra-fast` : family
}

/** Readable name for a snake_case id: sense_co2 -> sense CO2 */
const readable = (id: string) =>
  id.split(' + ').map((t) => t.replace(/_/g, ' ')).join(' and ')
    .replace(/\bco2\b/gi, 'CO2').replace(/\busb c\b/gi, 'USB-C').replace(/^mcu$/i, 'MCU')

/** A setting's name without its unit suffix: co2_alert_ppm (ppm) -> CO2 alert */
const settingName = (key: string, unit: string) => {
  const u = unit.trim().toLowerCase()
  const parts = key.split('_')
  return readable(parts.length > 1 && parts.at(-1) === u ? parts.slice(0, -1).join('_') : key)
}

function useRun(projectId: string | null) {
  const [events, setEvents] = useState<StageEvent[]>([])
  useEffect(() => {
    if (!projectId) return
    setEvents([])
    const es = new EventSource(`/api/projects/${projectId}/stream`)
    const onEvent = (msg: MessageEvent) => setEvents((prev) => [...prev, JSON.parse(msg.data) as StageEvent])
    for (const t of ['stage_started', 'stage_log', 'stage_completed', 'stage_skipped', 'stage_failed', 'check_result', 'run_finished'])
      es.addEventListener(t, onEvent)
    return () => es.close()
  }, [projectId])
  return events
}

interface Artifacts {
  spec: Spec | null; parts: PartSelection | null; netlist: Netlist | null; pcb: Omit<PcbArtifact, 'gerbers' | 'drill' | 'schematic_svg' | 'pick_place'> | null
  enclosure: Enclosure | null; firmware: Firmware | null; checks: CheckResult[] | null; bom: Bom | null; export: ExportArtifact | null
}

function derive(events: StageEvent[]) {
  // A re-run (after answering questions) restarts the log at the last "spec started".
  const lastStart = events.map((e) => e.type === 'stage_started' && e.stage === 'spec').lastIndexOf(true)
  const evs = lastStart > 0 ? events.slice(lastStart) : events
  const stages = Object.fromEntries(STAGE_ORDER.map((s) => [s, { status: 'idle' } as StageState])) as Record<StageId, StageState>
  const logs: { stage: StageId; message: string; at: number }[] = []
  const checks: CheckResult[] = []
  const errors: { stage: StageId; error: string }[] = []
  const art: Artifacts = { spec: null, parts: null, netlist: null, pcb: null, enclosure: null, firmware: null, checks: null, bom: null, export: null }
  let finished: string | null = null
  let lastDone: StageId | null = null
  const done: StageId[] = []
  for (const e of evs) {
    switch (e.type) {
      case 'stage_started': stages[e.stage] = { status: 'running' }; break
      case 'stage_log': logs.push(e); break
      case 'stage_completed':
        stages[e.stage] = { status: 'done', ms: e.duration_ms, cached: e.cached, provider: e.provider }
        ;(art as unknown as Record<string, unknown>)[e.stage] = e.artifact
        lastDone = e.stage
        done.push(e.stage)
        break
      case 'stage_skipped': stages[e.stage] = { status: 'skipped', note: e.reason }; break
      case 'stage_failed': stages[e.stage] = { status: 'failed' }; errors.push(e); break
      case 'check_result': checks.push(e.result); break
      case 'run_finished': finished = e.status; break
    }
  }
  return { stages, logs, checks, errors, art, finished, lastDone, done }
}

/** Project and tab live in the URL so a run can be reloaded or shared. */
function readUrl(): { p: string | null; tab: Tab | null } {
  if (typeof window === 'undefined') return { p: null, tab: null }
  const q = new URLSearchParams(window.location.search)
  const tab = q.get('tab') as Tab | null
  return { p: q.get('p'), tab: tab && TABS.includes(tab) ? tab : null }
}
function writeUrl(p: string | null, tab: Tab) {
  const q = new URLSearchParams()
  if (p) q.set('p', p)
  if (p) q.set('tab', tab)
  const s = q.toString()
  window.history.replaceState(null, '', s ? `?${s}` : window.location.pathname)
}

export default function Home() {
  const [prompt, setPrompt] = useState('')
  const [projectId, setProjectId] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [fieldError, setFieldError] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('schematic')
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const following = useRef(true)
  const events = useRun(projectId)
  const run = useMemo(() => derive(events), [events])
  const logRef = useRef<HTMLOListElement>(null)
  const promptRef = useRef<HTMLTextAreaElement>(null)
  const runRef = useRef<HTMLElement>(null)

  useEffect(() => {
    const { p, tab } = readUrl()
    if (p) setProjectId(p)
    if (tab) { setTab(tab); following.current = false }
  }, [])
  useEffect(() => writeUrl(projectId, tab), [projectId, tab])
  // Fetch the 3D viewer while the first stages run, so the board and case appear without a wait.
  useEffect(() => { if (projectId) void loadScene() }, [projectId])
  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight })
  }, [run.logs.length])
  // Follow the build: show each stage's result as it lands, paced so every visual is seen,
  // until the user picks a tab themselves.
  const followed = useRef(0)
  const showAt = useRef(0)
  useEffect(() => {
    if (run.done.length < followed.current) followed.current = 0
    const fresh = run.done.slice(followed.current)
    followed.current = run.done.length
    const timers: number[] = []
    let last: Tab | null = null
    for (const stage of fresh) {
      const next = FOLLOW[stage]
      if (!next || next === last) continue
      last = next
      const at = Math.max(Date.now(), showAt.current + DWELL_MS)
      showAt.current = at
      timers.push(window.setTimeout(() => { if (following.current) setTab(next) }, at - Date.now()))
    }
    return () => { if (!following.current) timers.forEach(clearTimeout) }
  }, [run.done])

  async function generate(text = prompt) {
    if (text.trim().length < 10) {
      setFieldError('Describe the device in at least 10 characters: what it senses, shows and how it is powered.')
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
      setProjectId(body.project_id)
      setTab('spec')
      // On one-column layouts the run sits below the intake: bring it into view.
      if (window.matchMedia('(max-width: 60rem)').matches) runRef.current?.scrollIntoView({ block: 'start' })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setSubmitting(false)
    }
  }

  async function sendAnswers() {
    if (!projectId) return
    following.current = true
    await fetch(`/api/projects/${projectId}/answer`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answers }) })
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    generate()
  }

  function pickTab(t: Tab) {
    following.current = false
    setTab(t)
  }

  const a = run.art
  const blocking = run.finished === 'needs_input' ? a.spec?.open_questions.filter((q) => q.blocking) ?? [] : []
  const running = projectId !== null && run.finished === null
  const busy = submitting || running
  const failedChecks = run.checks.filter((c) => !c.passed)

  return (
    <>
      <header className="bar">
        <div className="container bar__inner">
          <h1 className="wordmark"><a href="/" aria-label="ProtoForge home">ProtoForge</a></h1>
          <div className="bar__end">
            {a.spec && <p className="bar__project">{a.spec.name}</p>}
            {a.export && projectId
              ? <a className="btn btn--primary" href={`/api/projects/${projectId}/export.zip`} download>Download package</a>
              : <p className="bar__note">{running ? 'Building the package' : 'Prototype'}</p>}
          </div>
        </div>
      </header>

      <main className="container bench">
        <aside className="intake" aria-label="Describe a device">
          <form className="intake__form" onSubmit={onSubmit} noValidate>
            <label htmlFor="prompt" className="field-label">Describe the device</label>
            <textarea
              id="prompt"
              name="prompt"
              ref={promptRef}
              value={prompt}
              onChange={(e) => { setPrompt(e.target.value); if (fieldError) setFieldError(null) }}
              rows={5}
              className="input"
              placeholder="A desk sensor that shows temperature and humidity on a small screen, beeps if CO2 goes above 1000 ppm, and runs off USB-C."
              aria-invalid={fieldError ? 'true' : undefined}
              aria-describedby="prompt-help"
              aria-required="true"
            />
            <p id="prompt-help" className={fieldError ? 'help help--error' : 'help'}>
              {fieldError ?? 'What it senses, what it shows, how it is powered.'}
            </p>
            <button type="submit" className="btn btn--primary" disabled={busy} aria-busy={busy}>
              {running ? 'Generating the package' : submitting ? 'Starting' : 'Generate hardware package'}
            </button>
            {error && <p className="help help--error" role="alert">{error}</p>}
          </form>

          {blocking.length > 0 && (
            <section className="well questions" aria-labelledby="questions-h">
              <h2 id="questions-h">{blocking.length === 1 ? 'One answer before the parts' : 'Two answers before the parts'}</h2>
              {blocking.map((q, i) => (
                <div key={q.question} className="questions__field">
                  <label htmlFor={`q-${i}`} className="field-label">{q.question}</label>
                  <input
                    id={`q-${i}`}
                    name={`q-${i}`}
                    className="input"
                    placeholder={q.default_answer}
                    value={answers[q.question] ?? ''}
                    onChange={(e) => setAnswers({ ...answers, [q.question]: e.target.value })}
                  />
                </div>
              ))}
              <button type="button" onClick={sendAnswers} className="btn btn--primary">Continue</button>
            </section>
          )}

          <section className="examples" aria-labelledby="examples-h">
            <h2 id="examples-h">Examples</h2>
            <ul>
              {GOLDEN_PROMPTS.map((g) => (
                <li key={g.title}>
                  <button type="button" className="example" disabled={busy} onClick={() => { setPrompt(g.prompt); generate(g.prompt) }}>
                    <span className="example__title">{g.title}</span>
                    <span className="example__text">{g.prompt}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </aside>

        <section className="run" aria-label="Pipeline run" ref={runRef}>
          <ol className="schedule" aria-label="Pipeline stages">
            {STAGE_ORDER.map((s, i) => {
              const st = run.stages[s]
              const n = run.checks.filter((c) => c.stage === s && !c.passed && c.severity !== 'info').length
              return (
                <li key={s} className="stage" data-status={st.status} title={st.note ?? st.provider ?? undefined}>
                  <span className="stage__bar" aria-hidden="true" />
                  <span className="stage__name"><span className="stage__step num">{i + 1}</span>{STAGE_LABELS[s]}</span>
                  <span className="stage__status">
                    {st.status === 'done'
                      ? <><span className="num">{((st.ms ?? 0) / 1000).toFixed(1)} s</span>{st.cached ? ', cached' : ''}</>
                      : STATUS_WORD[st.status]}
                  </span>
                  {st.status === 'done' && st.provider && <span className="stage__by" title={`Built with Fireworks Nexus Auto, served by ${st.provider.split(':').pop()}`}>via {shortModel(st.provider)}</span>}
                  {n > 0 && <span className="stage__checks">{n} to read</span>}
                </li>
              )
            })}
          </ol>

          <div className="tabs" role="tablist" aria-label="Results">
            {TABS.map((t) => {
              const count = t === 'checks' ? failedChecks.filter((c) => c.severity !== 'info').length : 0
              return (
                <button key={t} type="button" role="tab" id={`tab-${t}`} aria-selected={tab === t} aria-controls={`panel-${t}`} className="tab" onClick={() => pickTab(t)}>
                  {TAB_LABELS[t]}{count > 0 && <span className="tab__count num">{count}</span>}
                </button>
              )
            })}
          </div>

          <div className="panel" role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
            {run.errors.map((e) => (
              <div key={e.stage} className="notice notice--error" role="alert">
                <p className="notice__title">The {STAGE_LABELS[e.stage].toLowerCase()} stage stopped</p>
                <pre className="notice__detail">{e.error}</pre>
                <p className="notice__next">Try again, or start from one of the examples.</p>
                <button type="button" className="btn btn--ghost" onClick={() => generate()} disabled={busy}>Try again</button>
              </div>
            ))}

            {!projectId && <EmptyRun onExample={() => { setPrompt(GOLDEN_PROMPTS[0].prompt); generate(GOLDEN_PROMPTS[0].prompt) }} busy={busy} />}

            {projectId && tab === 'spec' && (a.spec ? <SpecView spec={a.spec} /> : <Skeleton label="Writing the spec" />)}
            {projectId && tab === 'schematic' && (a.parts ? <SchematicPanel sel={a.parts} net={a.netlist} /> : <Pending what="The schematic" stage={run.stages.parts.status} after="the parts are chosen" />)}
            {projectId && tab === 'board' && (a.pcb ? <BoardView pcb={a.pcb} /> : <Pending what="The board" stage={run.stages.pcb.status} after="the netlist is built" />)}
            {projectId && tab === 'case' && (a.enclosure && a.pcb ? <CaseView pcb={a.pcb} enclosure={a.enclosure} /> : <Pending what="The case" stage={run.stages.enclosure.status} after="the board is laid out" />)}
            {projectId && tab === 'firmware' && (a.firmware ? <FirmwareView fw={a.firmware} netlist={a.netlist} /> : <Pending what="The firmware" stage={run.stages.firmware.status} after="the pins are assigned" />)}
            {projectId && tab === 'bom' && (a.bom ? <BomView bom={a.bom} /> : a.parts ? <PartsView sel={a.parts} /> : <Pending what="The bill of materials" stage={run.stages.bom.status} after="the parts are chosen" />)}
            {projectId && tab === 'checks' && <ChecksView checks={run.checks} finished={run.finished !== null} />}
            {projectId && tab === 'log' && (
              run.logs.length
                ? <ol ref={logRef} className="log">{run.logs.map((l, i) => <li key={i}><span className="log__stage">{l.stage}</span><code>{l.message}</code></li>)}</ol>
                : <p className="quiet">Nothing logged yet.</p>
            )}
          </div>
        </section>
      </main>
    </>
  )
}

function EmptyRun({ onExample, busy }: { onExample: () => void; busy: boolean }) {
  return (
    <div className="empty">
      <h2>The package builds here, stage by stage</h2>
      <p>The schematic draws itself, the board is routed, the case is shaped around it, and every check that proves it can be built.</p>
      <button type="button" className="btn btn--ghost" onClick={onExample} disabled={busy}>Run the air-quality example</button>
    </div>
  )
}

function Skeleton({ label }: { label: string }) {
  return (
    <div className="skeleton" aria-busy="true" aria-label={label}>
      <span className="skeleton__line skeleton__line--title" />
      <span className="skeleton__line" />
      <span className="skeleton__line skeleton__line--short" />
      <span className="skeleton__grid"><span /><span /><span /><span /></span>
    </div>
  )
}

function Pending({ what, stage, after }: { what: string; stage: Status; after: string }) {
  const text = stage === 'running' ? `${what} is being made now.` : stage === 'failed' ? `${what} could not be built.` : stage === 'skipped' ? `${what} was not built on this run.` : `${what} appears once ${after}.`
  return <p className="quiet pending">{text}</p>
}

function SchematicPanel({ sel, net }: { sel: PartSelection; net: Netlist | null }) {
  return (
    <div className="viz">
      <p className="viz__caption">
        <span className="num">{sel.parts.length}</span> parts
        {net ? <>, <span className="num">{net.nets.length}</span> nets. {net.pin_map.map((p) => `${p.signal.replace(/_/g, ' ')} on ${p.mcu_pin}`).join(', ')}.</> : '. Wiring next.'}
      </p>
      <Schematic selection={sel} netlist={net} />
    </div>
  )
}

/** Give the generated SVG a viewBox so it scales to its container. */
function scalable(svg: string) {
  if (/viewBox=/.test(svg.slice(0, 400))) return svg
  const m = svg.match(/<svg[^>]*\bwidth="([\d.]+)"[^>]*\bheight="([\d.]+)"/)
  return m ? svg.replace('<svg', `<svg viewBox="0 0 ${m[1]} ${m[2]}" preserveAspectRatio="xMidYMid meet"`) : svg
}

function BoardView({ pcb }: { pcb: NonNullable<Artifacts['pcb']> }) {
  const [view, setView] = useState<'layout' | '3d'>('layout')
  return (
    <div className="viz">
      <div className="viz__bar">
        <p className="viz__caption">
          <span className="num">{pcb.board.outline.width} x {pcb.board.outline.height}</span> mm, 2 layers, <span className="num">{pcb.traces}</span> traces, {pcb.routed ? 'every connection routed' : pcb.route_note}.
        </p>
        <div className="seg" role="group" aria-label="Board view">
          <button type="button" className="seg__btn" aria-pressed={view === 'layout'} onClick={() => setView('layout')}>Layout</button>
          <button type="button" className="seg__btn" aria-pressed={view === '3d'} onClick={() => setView('3d')}>3D</button>
        </div>
      </div>
      {view === 'layout'
        ? <div className="pcb-svg" role="img" aria-label="Routed PCB layout, top copper red, bottom copper blue" dangerouslySetInnerHTML={{ __html: scalable(pcb.pcb_svg) }} />
        : <div className="scene"><Scene3D board={pcb.board} mode="board" /></div>}
      {pcb.approximate_footprints.length > 0 && <p className="viz__note">Approximate footprints, to replace with datasheet land patterns before ordering: {pcb.approximate_footprints.join(', ')}.</p>}
    </div>
  )
}

function CaseView({ pcb, enclosure }: { pcb: NonNullable<Artifacts['pcb']>; enclosure: Enclosure }) {
  const [explode, setExplode] = useState(0.7)
  const [lid, setLid] = useState(true)
  const fitPass = enclosure.fit.filter((f) => f.passed).length
  return (
    <div className="viz">
      <div className="viz__bar">
        <p className="viz__caption">
          <span className="num">{enclosure.outer.l.toFixed(0)} x {enclosure.outer.w.toFixed(0)} x {enclosure.outer.h.toFixed(1)}</span> mm, snap-fit lid, <span className="num">{enclosure.cutouts.length}</span> cutouts, fit <span className="num">{fitPass}/{enclosure.fit.length}</span>.
        </p>
        <div className="viz__controls">
          <label className="range">
            <span>Assembled</span>
            <input type="range" min={0} max={1} step={0.01} value={explode} onChange={(e) => setExplode(+e.target.value)} aria-label="Pull the case apart" />
            <span>Exploded</span>
          </label>
          <button type="button" className="btn btn--ghost btn--sm" aria-pressed={lid} onClick={() => setLid(!lid)}>{lid ? 'Hide lid' : 'Show lid'}</button>
        </div>
      </div>
      <div className="scene scene--tall"><Scene3D board={pcb.board} enclosure={enclosure} mode="case" explode={explode} showLid={lid} /></div>
      <ul className="fit">
        {enclosure.fit.map((f) => <li key={f.id} data-passed={f.passed}>{f.passed ? 'Pass' : 'Fail'}: {f.message}</li>)}
      </ul>
      <p className="viz__files">
        <a href={`/api/blobs/${enclosure.files.base_stl}`} download="enclosure_base.stl">enclosure_base.stl</a>
        <a href={`/api/blobs/${enclosure.files.lid_stl}`} download="enclosure_lid.stl">enclosure_lid.stl</a>
      </p>
    </div>
  )
}

function FirmwareView({ fw, netlist }: { fw: Firmware; netlist: Netlist | null }) {
  const [file, setFile] = useState(0)
  const f = fw.files[Math.min(file, fw.files.length - 1)]
  return (
    <div className="viz">
      <div className={fw.compile.ok ? 'notice' : 'notice notice--warn'}>
        <p className="notice__title">{fw.compile.ok ? 'Compiles with zero errors' : fw.compile.attempts ? 'Does not compile yet' : 'Generated, not compiled on this server'}</p>
        <p className="notice__next">{fw.compile.attempts ? fw.compile.log.slice(-300) : 'Open the firmware folder in PlatformIO to build and flash it; the libraries are pinned in platformio.ini.'}</p>
      </div>
      {netlist && (
        <dl className="pins-dl">
          {netlist.pin_map.map((p) => <div key={p.signal}><dt>{p.signal.replace(/_/g, ' ')}</dt><dd className="num">{p.mcu_pin}</dd></div>)}
        </dl>
      )}
      <div className="seg" role="tablist" aria-label="Firmware files">
        {fw.files.map((x, i) => (
          <button key={x.path} type="button" role="tab" aria-selected={i === file} className="seg__btn" onClick={() => setFile(i)}>{x.path.split('/').pop()}</button>
        ))}
      </div>
      <pre className="code"><code>{f.content}</code></pre>
    </div>
  )
}

function BomView({ bom }: { bom: Bom }) {
  return (
    <div className="viz">
      <dl className="totals">
        <div><dt>Parts, per unit</dt><dd className="figure">${bom.parts_total_usd.toFixed(2)}</dd></div>
        {bom.estimates.map((e) => <div key={e.item}><dt>{e.item}</dt><dd className="figure">${e.usd.toFixed(2)}</dd></div>)}
        <div><dt>Total, estimated</dt><dd className="figure">${bom.grand_total_usd.toFixed(2)}</dd></div>
      </dl>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th scope="col">Refs</th><th scope="col">Part</th><th scope="col">LCSC</th><th scope="col">Qty</th><th scope="col">Unit</th><th scope="col">Line</th></tr></thead>
          <tbody>
            {bom.lines.map((l) => (
              <tr key={l.catalog_id}>
                <th scope="row">{l.refs.join(', ')}</th>
                <td>{l.mpn}<span className="table__sub">{l.description}</span></td>
                <td className="num">{l.lcsc ?? 'To confirm'}</td>
                <td className="num">{l.qty}</td>
                <td className="num">${l.unit_usd.toFixed(3)}</td>
                <td className="num">${l.line_usd.toFixed(2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="viz__note">{bom.note}</p>
    </div>
  )
}

function SpecView({ spec }: { spec: Spec }) {
  return (
    <article className="spec">
      <header className="spec__head">
        <h2 className="spec__name">{spec.name}</h2>
        <p className="lead">{spec.summary}</p>
      </header>

      <dl className="facts">
        <div><dt>Power</dt><dd>{spec.power.source === 'usb_c' ? 'USB-C' : spec.power.source === 'lipo' ? 'LiPo battery' : 'Coin cell'}</dd></div>
        <div><dt>Connectivity</dt><dd>{spec.connectivity === 'none' ? 'None' : spec.connectivity === 'wifi' ? 'Wi-Fi' : 'Bluetooth LE'}</dd></div>
        <div><dt>Environment</dt><dd>{spec.constraints.environment === 'indoor' ? 'Indoor' : 'Outdoor'}</dd></div>
        <div><dt>Budget</dt><dd>{spec.constraints.cost_ceiling_usd ? <span className="num">${spec.constraints.cost_ceiling_usd}</span> : 'Not stated'}</dd></div>
      </dl>

      {spec.parameters.length > 0 && (
        <section aria-labelledby="params-h">
          <h3 id="params-h">Settings</h3>
          <ul className="params">
            {spec.parameters.map((p) => (
              <li key={p.key}>
                <span className="figure">{p.value}<span className="figure__unit"> {p.unit}</span></span>
                <span className="params__key">{settingName(p.key, p.unit)}</span>
                <span className="params__why">{p.rationale}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="fn-h">
        <h3 id="fn-h">What it has to do</h3>
        <ul className="rows">
          {spec.functions.map((f) => (
            <li key={f.id}><span className="rows__key">{readable(f.id)}</span><span className="rows__val">{f.rationale}</span></li>
          ))}
        </ul>
      </section>

      {spec.assumptions.length > 0 && (
        <section aria-labelledby="as-h">
          <h3 id="as-h">Assumed, not stated</h3>
          <ul className="plain">{spec.assumptions.map((x) => <li key={x}>{x}</li>)}</ul>
        </section>
      )}

      {spec.open_questions.length > 0 && (
        <section aria-labelledby="oq-h">
          <h3 id="oq-h">Open questions</h3>
          <ul className="rows">
            {spec.open_questions.map((q) => (
              <li key={q.question}>
                <span className="rows__key">{q.question}</span>
                <span className="rows__val">{q.blocking ? 'Needs your answer. ' : ''}Default: {q.default_answer}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </article>
  )
}

function PartsView({ sel }: { sel: PartSelection }) {
  const byModel = sel.parts.filter((p) => p.source === 'llm').length
  return (
    <div className="parts">
      {sel.unmet.length > 0 && (
        <div className="notice notice--error" role="alert">
          {sel.unmet.map((u) => <p key={u.requirement}>Cannot meet {readable(u.requirement)}: {u.reason}</p>)}
        </div>
      )}
      <p className="parts__summary">
        <span className="num">{sel.parts.length}</span> parts. The model picked <span className="num">{byModel}</span> from the catalog; rules added the <span className="num">{sel.parts.length - byModel}</span> each datasheet requires.
      </p>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr><th scope="col">Ref</th><th scope="col">Part</th><th scope="col">Role</th><th scope="col">Picked by</th><th scope="col">Why</th></tr>
          </thead>
          <tbody>
            {sel.parts.map((p) => (
              <tr key={p.ref} data-source={p.source}>
                <th scope="row" className="num">{p.ref}</th>
                <td><code>{p.catalog_id}</code></td>
                <td className="table__role">{p.source === 'llm' ? readable(p.role) : p.role}</td>
                <td className="table__source">{p.source === 'llm' ? 'Model' : 'Rule'}</td>
                <td className="table__why">{p.rationale}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

const SEVERITY_TITLE = { error: 'Errors', warn: 'Warnings', info: 'Passed and notes' } as const

function ChecksView({ checks, finished }: { checks: CheckResult[]; finished: boolean }) {
  if (!checks.length) return <p className="quiet">{finished ? 'No check raised anything on this run.' : 'Checks report as each stage finishes.'}</p>
  const groups = {
    error: checks.filter((c) => !c.passed && c.severity === 'error'),
    warn: checks.filter((c) => !c.passed && c.severity === 'warn'),
    info: checks.filter((c) => c.passed || c.severity === 'info'),
  }
  return (
    <div className="checks">
      {(['error', 'warn', 'info'] as const).map((sev) => {
        const list = groups[sev]
        if (!list.length) return null
        return (
          <section key={sev} aria-labelledby={`sev-${sev}`}>
            <h3 id={`sev-${sev}`}>{SEVERITY_TITLE[sev]} <span className="num quiet-inline">{list.length}</span></h3>
            <ul>
              {list.map((c, i) => (
                <li key={i} className="check" data-severity={c.passed ? 'pass' : c.severity}>
                  <p className="check__msg">{c.message}</p>
                  {!c.passed && c.fix_suggestion && <p className="check__fix">To fix: {c.fix_suggestion}</p>}
                  <p className="check__id"><code>{c.id}</code> in the {c.stage} stage</p>
                </li>
              ))}
            </ul>
          </section>
        )
      })}
    </div>
  )
}
