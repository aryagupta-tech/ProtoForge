'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import type { CheckResult, PartSelection, Spec, StageEvent, StageId } from '@/lib/schemas'
import { GOLDEN_PROMPTS } from './golden'

const STAGE_LABELS: Record<StageId, string> = {
  spec: 'Spec', parts: 'Parts', netlist: 'Netlist', pcb: 'PCB', enclosure: 'Enclosure',
  firmware: 'Firmware', checks: 'Checks', bom: 'BOM', export: 'Export',
}
const STAGE_ORDER = Object.keys(STAGE_LABELS) as StageId[]

type Status = 'idle' | 'running' | 'done' | 'failed' | 'skipped'
interface StageState { status: Status; ms?: number; cached?: boolean; provider?: string | null; note?: string }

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

function derive(events: StageEvent[]) {
  // A re-run (after answering questions) restarts the log at the last "spec started".
  const lastStart = events.map((e) => e.type === 'stage_started' && e.stage === 'spec').lastIndexOf(true)
  const evs = lastStart > 0 ? events.slice(lastStart) : events
  const stages = Object.fromEntries(STAGE_ORDER.map((s) => [s, { status: 'idle' } as StageState])) as Record<StageId, StageState>
  const logs: { stage: StageId; message: string; at: number }[] = []
  const checks: CheckResult[] = []
  const errors: { stage: StageId; error: string }[] = []
  let spec: Spec | null = null
  let parts: PartSelection | null = null
  let finished: string | null = null
  for (const e of evs) {
    switch (e.type) {
      case 'stage_started': stages[e.stage] = { status: 'running' }; break
      case 'stage_log': logs.push(e); break
      case 'stage_completed':
        stages[e.stage] = { status: 'done', ms: e.duration_ms, cached: e.cached, provider: e.provider }
        if (e.stage === 'spec') spec = e.artifact as Spec
        if (e.stage === 'parts') parts = e.artifact as PartSelection
        break
      case 'stage_skipped': stages[e.stage] = { status: 'skipped', note: e.reason }; break
      case 'stage_failed': stages[e.stage] = { status: 'failed' }; errors.push(e); break
      case 'check_result': checks.push(e.result); break
      case 'run_finished': finished = e.status; break
    }
  }
  return { stages, logs, checks, errors, spec, parts, finished }
}

const DOT: Record<Status, string> = {
  idle: 'bg-zinc-700', running: 'bg-amber-400 animate-pulse', done: 'bg-emerald-400', failed: 'bg-red-500', skipped: 'bg-zinc-600',
}

export default function Home() {
  const [prompt, setPrompt] = useState('')
  const [projectId, setProjectId] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<'spec' | 'parts' | 'checks' | 'log'>('spec')
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const events = useRun(projectId)
  const run = useMemo(() => derive(events), [events])
  const logRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight })
  }, [run.logs.length])

  async function generate(text = prompt) {
    setSubmitting(true)
    setError(null)
    setAnswers({})
    try {
      const res = await fetch('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: text }) })
      const body = await res.json()
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`)
      setProjectId(body.project_id)
      setTab('spec')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setSubmitting(false)
    }
  }

  async function sendAnswers() {
    if (!projectId) return
    await fetch(`/api/projects/${projectId}/answer`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answers }) })
  }

  const blocking = run.finished === 'needs_input' ? run.spec?.open_questions.filter((q) => q.blocking) ?? [] : []
  const running = projectId !== null && run.finished === null

  return (
    <main className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-6">
      <header className="flex items-baseline justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-zinc-100">ProtoForge</h1>
          <p className="text-sm text-zinc-400">Describe a device. Get a buildable, validated hardware package.</p>
        </div>
        <span className="rounded border border-zinc-800 px-2 py-0.5 font-mono text-xs text-zinc-500">prototype · M0</span>
      </header>

      {/* Stage timeline */}
      <ol className="grid grid-cols-3 gap-2 sm:grid-cols-9">
        {STAGE_ORDER.map((s) => {
          const st = run.stages[s]
          const n = run.checks.filter((c) => c.stage === s && !c.passed).length
          return (
            <li key={s} title={st.note ?? st.provider ?? ''} className="rounded border border-zinc-800 bg-zinc-900/60 px-2 py-1.5">
              <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-200">
                <span className={`h-2 w-2 shrink-0 rounded-full ${DOT[st.status]}`} />
                {STAGE_LABELS[s]}
              </div>
              <div className="mt-0.5 font-mono text-[10px] text-zinc-500">
                {st.status === 'done' ? `${((st.ms ?? 0) / 1000).toFixed(1)}s${st.cached ? ' · cached' : ''}` : st.status === 'skipped' ? 'not built yet' : st.status}
                {n > 0 && <span className="ml-1 text-amber-400">· {n} check{n > 1 ? 's' : ''}</span>}
              </div>
            </li>
          )
        })}
      </ol>

      <div className="grid gap-4 lg:grid-cols-[minmax(280px,1fr)_2fr]">
        {/* Left: prompt + questions */}
        <section className="flex flex-col gap-3">
          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            rows={6}
            placeholder="A desk sensor that shows temperature and humidity on a small screen, beeps if CO2 goes above 1000 ppm, and runs off USB-C."
            className="w-full resize-y rounded border border-zinc-800 bg-zinc-950 p-3 text-sm text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-zinc-600"
          />
          <button
            onClick={() => generate()}
            disabled={submitting || running || prompt.trim().length < 10}
            className="rounded bg-zinc-100 px-3 py-2 text-sm font-medium text-zinc-900 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {running ? 'Generating…' : 'Generate hardware package'}
          </button>
          {error && <p className="text-sm text-red-400">{error}</p>}

          {blocking.length > 0 && (
            <div className="flex flex-col gap-2 rounded border border-amber-500/40 bg-amber-500/5 p-3">
              <p className="text-sm font-medium text-amber-300">A few questions before continuing</p>
              {blocking.map((q) => (
                <label key={q.question} className="flex flex-col gap-1 text-sm text-zinc-300">
                  {q.question}
                  <input
                    className="rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-zinc-100"
                    placeholder={q.default_answer}
                    value={answers[q.question] ?? ''}
                    onChange={(e) => setAnswers({ ...answers, [q.question]: e.target.value })}
                  />
                </label>
              ))}
              <button onClick={sendAnswers} className="self-start rounded bg-amber-300 px-3 py-1 text-sm font-medium text-zinc-900">Continue</button>
            </div>
          )}

          <div className="flex flex-col gap-2">
            <p className="text-xs uppercase tracking-wide text-zinc-500">Examples</p>
            {GOLDEN_PROMPTS.map((g) => (
              <button
                key={g.title}
                disabled={running}
                onClick={() => { setPrompt(g.prompt); generate(g.prompt) }}
                className="rounded border border-zinc-800 bg-zinc-900/40 p-2 text-left text-sm hover:border-zinc-600 disabled:opacity-40"
              >
                <span className="font-medium text-zinc-200">{g.title}</span>
                <span className="mt-0.5 block text-xs text-zinc-500">{g.prompt}</span>
              </button>
            ))}
          </div>
        </section>

        {/* Right: tabs */}
        <section className="flex min-h-[420px] flex-col rounded border border-zinc-800 bg-zinc-900/40">
          <nav className="flex gap-1 border-b border-zinc-800 px-2">
            {(['spec', 'parts', 'checks', 'log'] as const).map((t) => (
              <button key={t} onClick={() => setTab(t)}
                className={`px-3 py-2 text-sm capitalize ${tab === t ? 'border-b-2 border-zinc-100 text-zinc-100' : 'text-zinc-500 hover:text-zinc-300'}`}>
                {t}{t === 'checks' && run.checks.length ? ` (${run.checks.length})` : ''}
              </button>
            ))}
          </nav>
          <div className="flex-1 overflow-auto p-4 text-sm">
            {!projectId && <p className="text-zinc-500">Pick an example or describe a device to start.</p>}
            {run.errors.map((e) => (
              <pre key={e.stage} className="mb-3 whitespace-pre-wrap rounded border border-red-500/40 bg-red-500/5 p-3 font-mono text-xs text-red-300">
                {STAGE_LABELS[e.stage]} failed: {e.error}
              </pre>
            ))}
            {tab === 'spec' && run.spec && <SpecView spec={run.spec} />}
            {tab === 'parts' && run.parts && <PartsView sel={run.parts} />}
            {tab === 'checks' && <ChecksView checks={run.checks} />}
            {tab === 'log' && (
              <div ref={logRef} className="max-h-[520px] overflow-auto font-mono text-xs text-zinc-400">
                {run.logs.map((l, i) => (
                  <div key={i}><span className="text-zinc-600">[{l.stage}]</span> {l.message}</div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>
    </main>
  )
}

function SpecView({ spec }: { spec: Spec }) {
  return (
    <div className="flex flex-col gap-4">
      <div>
        <h2 className="text-lg font-semibold text-zinc-100">{spec.name}</h2>
        <p className="text-zinc-400">{spec.summary}</p>
      </div>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Fact k="Power" v={spec.power.source.replace('_', '-')} />
        <Fact k="Connectivity" v={spec.connectivity} />
        <Fact k="Environment" v={spec.constraints.environment} />
        <Fact k="Cost ceiling" v={spec.constraints.cost_ceiling_usd ? `$${spec.constraints.cost_ceiling_usd}` : '—'} />
      </dl>
      <Block title="Functions">
        {spec.functions.map((f) => (
          <li key={f.id}><span className="font-mono text-emerald-300">{f.id}</span> <span className="text-zinc-400">: {f.rationale}</span></li>
        ))}
      </Block>
      {spec.parameters.length > 0 && (
        <Block title="Parameters">
          {spec.parameters.map((p) => (
            <li key={p.key}><span className="font-mono text-zinc-200">{p.key} = {p.value} {p.unit}</span> <span className="text-zinc-500">: {p.rationale}</span></li>
          ))}
        </Block>
      )}
      {spec.assumptions.length > 0 && <Block title="Assumptions">{spec.assumptions.map((a) => <li key={a} className="text-zinc-400">{a}</li>)}</Block>}
      {spec.open_questions.length > 0 && (
        <Block title="Open questions">
          {spec.open_questions.map((q) => (
            <li key={q.question} className="text-zinc-400">{q.question} <span className="text-zinc-500">(default: {q.default_answer}{q.blocking ? ', blocking' : ''})</span></li>
          ))}
        </Block>
      )}
    </div>
  )
}

function PartsView({ sel }: { sel: PartSelection }) {
  return (
    <div className="flex flex-col gap-3">
      {sel.unmet.length > 0 && (
        <div className="rounded border border-red-500/40 bg-red-500/5 p-3 text-red-300">
          {sel.unmet.map((u) => <p key={u.requirement}>Cannot meet <b>{u.requirement}</b>: {u.reason}</p>)}
        </div>
      )}
      <table className="w-full text-left text-xs">
        <thead className="text-zinc-500">
          <tr><th className="py-1 pr-2">Ref</th><th className="pr-2">Part</th><th className="pr-2">Role</th><th>Rationale</th></tr>
        </thead>
        <tbody>
          {sel.parts.map((p) => (
            <tr key={p.ref} className="border-t border-zinc-800 align-top">
              <td className="py-1.5 pr-2 font-mono text-zinc-300">{p.ref}</td>
              <td className="pr-2 font-mono text-zinc-200">{p.catalog_id}</td>
              <td className="pr-2 text-zinc-400">{p.role}</td>
              <td className="text-zinc-400">
                <span className={`mr-1 rounded px-1 font-mono text-[10px] ${p.source === 'llm' ? 'bg-sky-500/15 text-sky-300' : 'bg-zinc-700/40 text-zinc-400'}`}>{p.source === 'llm' ? 'AI' : 'rule'}</span>
                {p.rationale}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function ChecksView({ checks }: { checks: CheckResult[] }) {
  if (!checks.length) return <p className="text-zinc-500">No check results yet.</p>
  const color = { error: 'border-red-500/40 text-red-300', warn: 'border-amber-500/40 text-amber-300', info: 'border-zinc-700 text-zinc-300' }
  return (
    <ul className="flex flex-col gap-2">
      {checks.map((c, i) => (
        <li key={i} className={`rounded border p-3 ${color[c.severity]}`}>
          <p className="font-mono text-[10px] uppercase opacity-70">{c.severity} · {c.id}</p>
          <p>{c.message}</p>
          {c.fix_suggestion && <p className="mt-1 text-zinc-400">Fix: {c.fix_suggestion}</p>}
        </li>
      ))}
    </ul>
  )
}

function Fact({ k, v }: { k: string; v: string }) {
  return (
    <div className="rounded border border-zinc-800 px-2 py-1">
      <dt className="text-[10px] uppercase text-zinc-500">{k}</dt>
      <dd className="text-zinc-200">{v}</dd>
    </div>
  )
}

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <h3 className="mb-1 text-xs uppercase tracking-wide text-zinc-500">{title}</h3>
      <ul className="flex flex-col gap-1">{children}</ul>
    </div>
  )
}
