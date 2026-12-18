'use client'

/**
 * Design assistant: ask about the design in plain words and get an answer made of live
 * controls. The model writes OpenUI Lang (lib/openui/assist.ts); OpenUI's <Renderer> draws
 * it with the components below, and every control applies a real change to the design.
 */
import { Renderer, useIsStreaming, useTriggerAction, type ActionEvent, type ComponentRenderer } from '@openuidev/react-lang'
import { createContext, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ASSIST_ROOT, assistLibrary, fixedShape, stripFences, type AssistAction } from '@/lib/openui/assist'
import { MASKS, caseColorName, caseStops, isCaseColor, type Customization, type PartOption, type Spec } from '@/lib/schemas'

const REPLACE = '\n%%PF_REPLACE%%\n'

interface Data {
  form: string
  options: PartOption[]
  params: Spec['parameters']
  custom: Customization | null
  shape: string
  busy: boolean
  pending: string | null
  applied: Set<string>
}
const Ctx = createContext<Data | null>(null)
const useData = () => useContext(Ctx)!

const usd = (n: number) => `${n < 0 ? '-' : '+'}$${Math.abs(n).toFixed(2)}`
const words = (s: string) => s.replace(/_/g, ' ')
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const JOB: Record<string, string> = { mcu: 'Microcontroller' }
const job = (role: string) => JOB[role] ?? cap(words(role).replace(/ \+ /g, ' and '))
/** "ocean gradient (#.. to #..)" reads as "Ocean gradient"; custom colours keep their stops. */
const colorWord = (c: string) => cap(caseColorName(c).replace(/^(\w+ gradient) \(.*\)$/, '$1'))
const Delta = ({ usd: d }: { usd: number }) => <span className="num" data-save={d < 0 || undefined}>{usd(d)} per unit</span>

/** One control row: what it changes, why, and the button that applies it. */
function Control({ id, action, label, title, detail, why, swatch, current }: {
  id: string; action: AssistAction; label: string; title: ReactNode; detail?: ReactNode; why?: string; swatch?: ReactNode; current?: boolean
}) {
  const d = useData()
  const trigger = useTriggerAction()
  const streaming = useIsStreaming()
  const done = d.applied.has(id)
  const pending = d.pending === id
  return (
    <div className="ai-opt" data-done={done || undefined}>
      {swatch}
      <div className="ai-opt__text">
        <p className="ai-opt__title">{title}</p>
        {detail && <p className="ai-opt__detail">{detail}</p>}
        {why && <p className="ai-opt__why">{why}</p>}
      </div>
      <button type="button" className="btn btn--ghost btn--sm ai-opt__go" aria-busy={pending}
        disabled={streaming || d.busy || !!d.pending || done || current}
        onClick={() => void trigger(label, undefined, action)}>
        {current ? 'In use' : done ? 'Applied' : pending ? 'Applying' : 'Apply'}
      </button>
    </div>
  )
}

const PartSwap: ComponentRenderer<{ role: string; partId: string; why?: string }> = ({ props }) => {
  const d = useData()
  const o = d.options.find((x) => x.role === props.role)
  if (!o) return null
  const cur = o.choices.find((c) => c.id === o.current)
  if (props.partId === 'none' || props.partId === '') {
    if (!o.removable || !cur) return null
    return <Control id={`part:${o.role}:none`} action={{ type: 'pf_part', params: { role: o.role, id: null } }} label={`Leave out the ${words(o.role)}`}
      title={<>{job(o.role)}: leave out <span className="num">{cur.mpn}</span></>} detail={<Delta usd={-cur.unit_usd} />} why={props.why} />
  }
  const next = o.choices.find((c) => c.id === props.partId)
  if (!next) return null
  return <Control id={`part:${o.role}:${next.id}`} action={{ type: 'pf_part', params: { role: o.role, id: next.id } }} label={`Use ${next.mpn} for the ${words(o.role)}`}
    current={o.current === next.id}
    title={<>{job(o.role)}: {cur ? <><span className="num">{cur.mpn}</span> to </> : 'add '}<span className="num">{next.mpn}</span></>}
    detail={<>{cur ? <Delta usd={next.unit_usd - cur.unit_usd} /> : <span className="num">${next.unit_usd.toFixed(2)} per unit</span>}{next.verified ? '' : ', footprint not yet verified'}</>}
    why={props.why} />
}

const SHAPE_WORD: Record<string, string> = { box: 'Box', rounded: 'Rounded', pebble: 'Pebble', puck: 'Puck', capsule: 'Capsule' }
const ShapePick: ComponentRenderer<{ shape: string; why?: string }> = ({ props }) => {
  const d = useData()
  if (!SHAPE_WORD[props.shape] || d.shape === 'mouse' || fixedShape(d.form)) return null
  return <Control id={`shape:${props.shape}`} action={{ type: 'pf_shape', params: { shape: props.shape as never } }} label={`Make the case a ${props.shape}`}
    current={d.shape === props.shape} title={<>Case shape: {SHAPE_WORD[props.shape]}</>} why={props.why}
    swatch={<span className={`ai-opt__shape ai-opt__shape--${props.shape}`} aria-hidden="true" />} />
}

const ColorPick: ComponentRenderer<{ color: string; why?: string }> = ({ props }) => {
  const d = useData()
  const color = props.color?.trim().toLowerCase()
  if (!color || !isCaseColor(color)) return null
  const stops = caseStops(color)
  const bg = stops.length > 1 ? `linear-gradient(135deg, ${stops.join(', ')})` : stops[0]
  return <Control id={`color:${color}`} action={{ type: 'pf_color', params: { color } }} label={`Make the case ${colorWord(color).toLowerCase()}`}
    current={(d.custom?.enclosure.color ?? 'black') === color} title={<>Case colour: {colorWord(color)}</>} why={props.why?.toLowerCase() === colorWord(color).toLowerCase() ? undefined : props.why}
    swatch={<span className="ai-opt__swatch" style={{ background: bg }} aria-hidden="true" />} />
}

const FinishPick: ComponentRenderer<{ finish: 'matte' | 'silk' | 'gloss'; why?: string }> = ({ props }) => {
  const d = useData()
  if (!['matte', 'silk', 'gloss'].includes(props.finish)) return null
  return <Control id={`finish:${props.finish}`} action={{ type: 'pf_finish', params: { finish: props.finish } }} label={`Use a ${props.finish} finish`}
    current={(d.custom?.enclosure.finish ?? 'matte') === props.finish} title={<>Finish: {cap(props.finish)}</>} why={props.why}
    swatch={<span className={`ai-opt__swatch ai-opt__swatch--${props.finish}`} aria-hidden="true" />} />
}

const MaskPick: ComponentRenderer<{ mask: string; why?: string }> = ({ props }) => {
  const d = useData()
  const hex = MASKS[props.mask as keyof typeof MASKS]
  if (!hex) return null
  return <Control id={`mask:${props.mask}`} action={{ type: 'pf_mask', params: { mask: props.mask as keyof typeof MASKS } }} label={`Make the board ${props.mask}`}
    current={(d.custom?.board.mask ?? 'green') === props.mask} title={<>Board colour: {cap(props.mask)}</>} why={props.why}
    swatch={<span className="ai-opt__swatch ai-opt__swatch--board" style={{ background: hex }} aria-hidden="true" />} />
}

const ParamSet: ComponentRenderer<{ key: string; value: number; why?: string }> = ({ props }) => {
  const d = useData()
  const p = d.params.find((x) => x.key === props.key)
  if (!p || typeof props.value !== 'number' || !Number.isFinite(props.value)) return null
  const now = d.custom?.parameters[p.key] ?? p.value
  return <Control id={`param:${p.key}:${props.value}`} action={{ type: 'pf_param', params: { key: p.key, value: props.value } }} label={`Set ${words(p.key)} to ${props.value} ${p.unit}`}
    current={now === props.value} title={<>{cap(words(p.key))}: <span className="num">{now} to {props.value} {p.unit}</span></>} why={props.why} />
}

const EditButton: ComponentRenderer<{ label: string; instruction: string }> = ({ props }) => {
  if (!props.instruction || props.instruction.trim().length < 3) return null
  return <Control id={`edit:${props.instruction}`} action={{ type: 'pf_edit', params: { instruction: props.instruction.trim().slice(0, 500) } }} label={props.instruction}
    title={props.label || props.instruction} detail="Redesigns the parts and board" />
}

const library = assistLibrary({
  [ASSIST_ROOT]: ({ props, renderNode }) => (
    <div className="ai-answer">
      {props.title && <h3 className="ai-answer__title">{props.title as string}</h3>}
      {renderNode(props.children)}
    </div>
  ),
  Text: ({ props }) => <p className="ai-text">{props.text}</p>,
  Warning: ({ props }) => <p className="ai-warn">{props.text}</p>,
  Stats: ({ props, renderNode }) => <dl className="ai-stats">{renderNode(props.items)}</dl>,
  Stat: ({ props }) => <div><dt>{props.label}</dt><dd className="num">{props.value}</dd></div>,
  Section: ({ props, renderNode }) => (
    <section className="ai-section">
      <h4 className="ai-section__title">{props.title}</h4>
      <div className="ai-section__items">{renderNode(props.items)}</div>
    </section>
  ),
  PartSwap, ShapePick, ColorPick, FinishPick, MaskPick, ParamSet, EditButton,
})

const ASK: Record<string, string[]> = {
  keypad: ['Make it cheaper', 'Make it look cooler', 'Change the switches', 'What can I change?'],
  mouse: ['Make it cheaper', 'Make it look cooler', 'Change the click switches', 'What can I change?'],
  default: ['Make it cheaper', 'Make it look cooler', 'Make it smaller', 'What can I change?'],
}

export function Assistant({ projectId, form, options, params, custom, shape, busy, onAction }: {
  projectId: string
  form?: string
  options: PartOption[]
  params: Spec['parameters']
  custom: Customization | null
  shape: string
  busy: boolean
  /** Apply one change; resolves with a short description, rejects with a readable error. */
  onAction: (a: AssistAction) => Promise<void>
}) {
  const [text, setText] = useState('')
  const [asked, setAsked] = useState<string | null>(null)
  const [response, setResponse] = useState<string | null>(null)
  const [streaming, setStreaming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  const [applied, setApplied] = useState<Set<string>>(new Set())
  const [note, setNote] = useState<string | null>(null)
  const [cut, setCut] = useState(false)
  const abort = useRef<AbortController | null>(null)
  useEffect(() => () => abort.current?.abort(), [])
  useEffect(() => { abort.current?.abort(); setResponse(null); setAsked(null); setApplied(new Set()) }, [projectId])

  async function ask(message: string) {
    const m = message.trim()
    if (m.length < 2) { setError('Ask something, for example "make it cheaper".'); return }
    abort.current?.abort()
    const ac = new AbortController()
    abort.current = ac
    setAsked(m); setResponse(''); setError(null); setNote(null); setApplied(new Set()); setStreaming(true)
    try {
      const res = await fetch(`/api/projects/${projectId}/assist`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: m }), signal: ac.signal })
      if (!res.ok || !res.body) {
        const b = await res.json().catch(() => ({}))
        throw new Error(b.error ?? `HTTP ${res.status}`)
      }
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
      let all = ''
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        all += value
        const cut = all.lastIndexOf(REPLACE)
        setResponse(stripFences(cut >= 0 ? all.slice(cut + REPLACE.length) : all))
      }
      setText('')
    } catch (e) {
      if (ac.signal.aborted) return
      setError((e as Error).message === 'Failed to fetch' ? 'Could not reach the server. Check your connection and ask again.' : (e as Error).message)
      setResponse(null)
    } finally {
      if (abort.current === ac) setStreaming(false)
    }
  }

  async function act(e: ActionEvent) {
    if (!e.type?.startsWith('pf_')) return
    const a = { type: e.type, params: e.params } as AssistAction
    const id = a.type === 'pf_part' ? `part:${a.params.role}:${a.params.id ?? 'none'}`
      : a.type === 'pf_shape' ? `shape:${a.params.shape}` : a.type === 'pf_color' ? `color:${a.params.color}`
      : a.type === 'pf_finish' ? `finish:${a.params.finish}` : a.type === 'pf_mask' ? `mask:${a.params.mask}`
      : a.type === 'pf_param' ? `param:${a.params.key}:${a.params.value}` : `edit:${a.params.instruction}`
    setPending(id); setError(null)
    try {
      await onAction(a)
      setApplied((s) => new Set(s).add(id))
      setNote(`${e.humanFriendlyMessage}. Rebuilding the design.`)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setPending(null)
    }
  }

  const onSubmit = (e: FormEvent) => { e.preventDefault(); void ask(text) }
  const suggest = ASK[form ?? ''] ?? ASK.default
  return (
    <section className="ai" aria-labelledby="ai-h">
      <div className="ai__head">
        <h2 id="ai-h" className="chat__title">Ask the design assistant</h2>
        <p className="ai__by">Answers are live controls, drawn with OpenUI</p>
      </div>
      <form className="chat__form" onSubmit={onSubmit} noValidate>
        <label htmlFor="ai-in" className="visually-hidden">Ask about this design</label>
        <input id="ai-in" name="ask" className="input" value={text} onChange={(e) => { setText(e.target.value); setError(null) }}
          placeholder="Make it cheaper, cooler, smaller..." autoComplete="off" maxLength={500} disabled={streaming} />
        <button type="submit" className="btn btn--primary btn--sm" disabled={streaming} aria-busy={streaming}>{streaming ? 'Thinking' : 'Ask'}</button>
      </form>
      {!asked && (
        <ul className="chips chips--small" aria-label="Example questions">
          {suggest.map((s) => <li key={s}><button type="button" className="chip" onClick={() => void ask(s)}>{s}</button></li>)}
        </ul>
      )}
      {asked && <p className="chat__you ai__q">{asked}</p>}
      {asked && streaming && !response && <p className="ai__wait" aria-live="polite"><span className="pulse" aria-hidden="true" /> Reading the design</p>}
      <Ctx.Provider value={{ form: form ?? 'box', options, params, custom, shape, busy, pending, applied }}>
        <div aria-live="polite" aria-busy={streaming}>
          {response ? <Renderer response={response} library={library} isStreaming={streaming} onAction={(e) => void act(e)}
            onParseResult={(r) => setCut(!!r && (r.meta.incomplete || r.meta.unresolved.length > 0))} /> : null}
        </div>
      </Ctx.Provider>
      {cut && !streaming && response && <p className="help" role="status">The answer was cut off. Ask again for the full list.</p>}
      {note && !error && <p className="help" role="status">{note}</p>}
      {busy && asked && !streaming && <p className="help">Controls unlock when the rebuild finishes.</p>}
      {error && <p className="help help--error" role="alert">{error}</p>}
    </section>
  )
}
