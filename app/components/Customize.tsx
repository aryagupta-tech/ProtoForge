'use client'

/**
 * Everything a person can change after the model's first design: each part (from catalog
 * alternatives that do the same job), each setting, the case and the board. Changes are a
 * draft until applied; applying rebuilds only what they touch.
 */
import { useEffect, useMemo, useState } from 'react'
import { caseDefaults } from '@/lib/enclosure/profile'
import { FINISHES, MASKS, type EnclosureParams, type CaseShape, type Customization, type Mask, type PartOption, type Spec } from '@/lib/schemas'
import { ColorPicker } from './ColorPicker'

const settingName = (key: string, unit: string) => {
  const parts = key.split('_')
  return readable(parts.length > 1 && parts.at(-1) === unit.trim().toLowerCase() ? parts.slice(0, -1).join('_') : key)
}
const readable = (id: string) =>
  id.split(' + ').map((t) => t.replace(/_/g, ' ')).join(' and ').replace(/\bco2\b/gi, 'CO2').replace(/^mcu$/i, 'Microcontroller')

const EMPTY: Customization = { parts: {}, parameters: {}, enclosure: {}, board: {} }
const WALLS = [1.6, 2.0, 2.4, 3.0]
const CORNERS = [1, 3, 5]
const THICKNESS = [0.8, 1.0, 1.2, 1.6] as const
/** Case shapes with a small top-view outline each. */
const SHAPES: [CaseShape, string, string][] = [
  ['box', 'Box', 'M4 5h32v18H4z'],
  ['rounded', 'Rounded', 'M10 5h20a6 6 0 0 1 6 6v6a6 6 0 0 1-6 6H10a6 6 0 0 1-6-6v-6a6 6 0 0 1 6-6z'],
  ['pebble', 'Pebble', 'M20 4c11 0 16 2 16 10s-5 10-16 10S4 22 4 14 9 4 20 4z'],
  ['puck', 'Puck', 'M20 3a11 11 0 1 1 0 22a11 11 0 1 1 0-22z'],
  ['capsule', 'Capsule', 'M13 6h14a8 8 0 0 1 0 16H13a8 8 0 0 1 0-16z'],
]

function clean(c: Partial<Customization>): Customization {
  return { parts: { ...c.parts }, parameters: { ...c.parameters }, enclosure: { ...c.enclosure }, board: { ...c.board } }
}
const same = (a: Customization, b: Customization) => JSON.stringify(clean(a)) === JSON.stringify(clean(b))

export function Customize({ options, spec, applied, builtCase, busy, onApply }: {
  options: PartOption[]
  spec: Spec
  applied: Customization | null
  builtCase?: EnclosureParams
  busy: boolean
  onApply: (c: Customization) => Promise<void>
}) {
  const base = clean({ ...EMPTY, ...(applied ?? {}) })
  const [draft, setDraft] = useState<Customization>(() => base)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => setDraft(clean({ ...EMPTY, ...(applied ?? {}) })), [applied])
  const [saving, setSaving] = useState(false)
  const dirty = !same(draft, base)
  const changed = useMemo(() => {
    let n = 0
    for (const k of new Set([...Object.keys(draft.parts), ...Object.keys(base.parts)])) if (draft.parts[k] !== base.parts[k]) n++
    for (const k of new Set([...Object.keys(draft.parameters), ...Object.keys(base.parameters)])) if (draft.parameters[k] !== base.parameters[k]) n++
    for (const k of new Set([...Object.keys(draft.enclosure), ...Object.keys(base.enclosure)])) if ((draft.enclosure as Record<string, unknown>)[k] !== (base.enclosure as Record<string, unknown>)[k]) n++
    for (const k of new Set([...Object.keys(draft.board), ...Object.keys(base.board)])) if ((draft.board as Record<string, unknown>)[k] !== (base.board as Record<string, unknown>)[k]) n++
    return n
  }, [draft, base])

  const setPart = (role: string, model: string, value: string) => {
    const parts = { ...draft.parts }
    if (value === model) delete parts[role]
    else parts[role] = value === '__none' ? null : value
    setDraft({ ...draft, parts })
  }
  const setParam = (key: string, value: string, original: number) => {
    const parameters = { ...draft.parameters }
    const n = Number(value)
    if (value === '' || !Number.isFinite(n) || n === original) delete parameters[key]
    else parameters[key] = n
    setDraft({ ...draft, parameters })
  }
  const setEnc = <K extends keyof Customization['enclosure']>(k: K, v: Customization['enclosure'][K]) => setDraft({ ...draft, enclosure: { ...draft.enclosure, [k]: v } })
  const setBoard = <K extends keyof Customization['board']>(k: K, v: Customization['board'][K]) => setDraft({ ...draft, board: { ...draft.board, [k]: v } })

  async function apply(next: Customization) {
    if (busy || saving) return
    setSaving(true)
    setError(null)
    try { await onApply(next) } catch (e) { setError((e as Error).message) } finally { setSaving(false) }
  }

  const defaults = builtCase ?? caseDefaults(spec)
  const color = draft.enclosure.color ?? defaults.color
  const { shape: defaultShape, mount: defaultMount } = defaults
  const mask = draft.board.mask ?? 'green'

  return (
    <section className="custom" aria-labelledby="custom-h">
      <h2 id="custom-h" className="custom__title">Make it yours</h2>

      <fieldset className="custom__group">
        <legend>Parts</legend>
        {options.map((o) => {
          const value = o.role in draft.parts ? (draft.parts[o.role] ?? '__none') : o.model_pick
          const id = `part-${o.role.replace(/[^a-z0-9]+/gi, '-')}`
          return (
            <div key={o.role} className="custom__row">
              <label htmlFor={id} className="custom__label">{readable(o.role)}</label>
              <select id={id} name={id} className="select" value={value} onChange={(e) => setPart(o.role, o.model_pick, e.target.value)}>
                {o.choices.map((c) => (
                  <option key={c.id} value={c.id}>{c.mpn}, ${c.unit_usd.toFixed(2)}{c.id === o.model_pick ? ' (model pick)' : ''}</option>
                ))}
                {o.removable && <option value="__none">Leave it out</option>}
              </select>
            </div>
          )
        })}
        <p className="custom__hint">Only parts that do the same job are offered, and their support parts follow automatically.{options.some((o) => o.choices.some((c) => !c.verified)) ? ' Catalog entries still await their datasheet check.' : ''}</p>
      </fieldset>

      {spec.parameters.length > 0 && (
        <fieldset className="custom__group">
          <legend>Settings</legend>
          {spec.parameters.map((p) => {
            const id = `param-${p.key}`
            // Some generated units describe discrete choices, e.g. enum(0=C,1=F).
            const choices = /^enum\((.+)\)$/i.exec(p.unit)?.[1].split(',').map(pair => pair.split('=').map(x => x.trim()))
            const value = draft.parameters[p.key] ?? p.value
            if (choices?.every(([key, label]) => key && Number.isFinite(+key) && label) && choices.some(([key]) => +key === value)) {
              return (
                <div key={id} className="custom__row custom__row--num">
                  <label htmlFor={id} className="custom__label">{settingName(p.key, p.unit)}</label>
                  <select id={id} className="select" value={value} onChange={e => setParam(p.key, e.target.value, p.value)}>
                    {choices.map(([key, label]) => <option key={key} value={Number(key)}>{label}</option>)}
                  </select>
                </div>
              )
            }
            return (
              <div key={p.key} className="custom__row custom__row--num">
                <label htmlFor={id} className="custom__label">{settingName(p.key, p.unit)}</label>
                <span className="custom__num">
                  <input id={id} name={id} type="number" inputMode="decimal" step="any" className="input input--num"
                    value={value} onChange={(e) => setParam(p.key, e.target.value, p.value)} />
                  <span className="custom__unit">{p.unit}</span>
                </span>
              </div>
            )
          })}
        </fieldset>
      )}

      <fieldset className="custom__group">
        <legend>Case</legend>
        <div className="custom__row">
          <span className="custom__label">Colour</span>
          <ColorPicker value={color} onChange={(v) => setEnc('color', v)} />
        </div>
        <div className="custom__row">
          <span className="custom__label" id="finish-l">Finish</span>
          <div className="seg seg--small" role="radiogroup" aria-labelledby="finish-l">
            {FINISHES.map((f) => (
              <button key={f} type="button" role="radio" aria-checked={(draft.enclosure.finish ?? 'matte') === f} className="seg__btn" onClick={() => setEnc('finish', f)}>{f[0].toUpperCase() + f.slice(1)}</button>
            ))}
          </div>
        </div>
        <div className="custom__pair">
          <div className="custom__row">
            <label htmlFor="wall" className="custom__label">Wall</label>
            <select id="wall" name="wall" className="select" value={draft.enclosure.wall ?? 2} onChange={(e) => setEnc('wall', +e.target.value)}>
              {WALLS.map((w) => <option key={w} value={w}>{w.toFixed(1)} mm</option>)}
            </select>
          </div>
          <div className="custom__row">
            <label htmlFor="corner" className="custom__label">Corners</label>
            <select id="corner" name="corner" className="select" value={draft.enclosure.corner_radius ?? 3} onChange={(e) => setEnc('corner_radius', +e.target.value)}>
              {CORNERS.map((r) => <option key={r} value={r}>{r} mm radius</option>)}
            </select>
          </div>
        </div>
        {/* A mouse's shell and a keyboard's plate case follow from the product, not a pick. */}
        {spec.form_factor !== 'mouse' && spec.form_factor !== 'keypad' && (
          <div className="custom__row">
            <span className="custom__label" id="shape-l">Shape</span>
            <div className="shapes" role="radiogroup" aria-labelledby="shape-l">
              {SHAPES.map(([v, l, d]) => (
                <button key={v} type="button" role="radio" aria-checked={(draft.enclosure.shape ?? defaultShape) === v} className="shapes__btn" onClick={() => setEnc('shape', v)}>
                  <svg viewBox="0 0 40 28" aria-hidden="true"><path d={d} /></svg>
                  <span>{l}</span>
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="custom__row">
          <span className="custom__label" id="mount-l">Mounting</span>
          <div className="seg seg--small" role="radiogroup" aria-labelledby="mount-l">
            {([['none', 'Stands'], ['wall', 'Wall keyholes'], ['strap', 'Strap loops']] as const).map(([v, l]) => (
              <button key={v} type="button" role="radio" aria-checked={(draft.enclosure.mount ?? defaultMount) === v} className="seg__btn" onClick={() => setEnc('mount', v)}>{l}</button>
            ))}
          </div>
        </div>
        <div className="custom__row">
          <span className="custom__label" id="fit-l">Lid fit</span>
          <div className="seg seg--small" role="radiogroup" aria-labelledby="fit-l">
            {(['tight', 'standard', 'loose'] as const).map((f) => (
              <button key={f} type="button" role="radio" aria-checked={(draft.enclosure.fit ?? 'standard') === f} aria-pressed={(draft.enclosure.fit ?? 'standard') === f} className="seg__btn" onClick={() => setEnc('fit', f)}>{f[0].toUpperCase() + f.slice(1)}</button>
            ))}
          </div>
        </div>
        <div className="custom__row">
          <span className="custom__label" id="boss-l">Board screws</span>
          <div className="seg seg--small" role="radiogroup" aria-labelledby="boss-l">
            {([['heat_set_insert', 'Heat-set inserts'], ['self_tap', 'Self-tapping']] as const).map(([v, l]) => (
              <button key={v} type="button" role="radio" aria-checked={(draft.enclosure.boss_style ?? 'heat_set_insert') === v} aria-pressed={(draft.enclosure.boss_style ?? 'heat_set_insert') === v} className="seg__btn" onClick={() => setEnc('boss_style', v)}>{l}</button>
            ))}
          </div>
        </div>
      </fieldset>

      <fieldset className="custom__group">
        <legend>Board</legend>
        <div className="custom__row">
          <span className="custom__label" id="mask-l">Solder mask: {mask}</span>
          <div className="swatches" role="radiogroup" aria-labelledby="mask-l">
            {(Object.keys(MASKS) as Mask[]).map((m) => (
              <button key={m} type="button" role="radio" aria-checked={mask === m} aria-label={m} title={m} className="swatch"
                style={{ background: MASKS[m] }} onClick={() => setBoard('mask', m)} />
            ))}
          </div>
        </div>
        <div className="custom__row">
          <label htmlFor="thick" className="custom__label">Thickness</label>
          <select id="thick" name="thick" className="select" value={draft.board.thickness ?? 1.6} onChange={(e) => setBoard('thickness', +e.target.value as (typeof THICKNESS)[number])}>
            {THICKNESS.map((t) => <option key={t} value={t}>{t.toFixed(1)} mm</option>)}
          </select>
        </div>
      </fieldset>

      <div className="custom__actions" data-dirty={dirty}>
        <button type="button" className="btn btn--primary btn--sm" disabled={!dirty || busy || saving} aria-busy={busy || saving} onClick={() => void apply(draft)}>
          {busy ? 'Rebuilding' : dirty ? `Apply ${changed} change${changed === 1 ? '' : 's'}` : 'No changes'}
        </button>
        <button type="button" className="btn btn--ghost btn--sm" disabled={busy || saving || same(base, EMPTY) && same(draft, EMPTY)} onClick={() => { if (same(base, EMPTY)) setDraft(EMPTY); else void apply(EMPTY) }}>Undo all changes</button>
      </div>
      {error && <p className="help help--error" role="alert">{error}</p>}
    </section>
  )
}
