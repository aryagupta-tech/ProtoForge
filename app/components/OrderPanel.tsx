'use client'

/**
 * Order the finished design: pick a quantity, see the made-and-shipped price, leave a shipping
 * address. No payment here: the maker reviews the design and confirms the final price by email.
 */
import { useEffect, useId, useState, type FormEvent } from 'react'

interface Quote { qty: number; per_unit_usd: number; build_usd: number; assembly_usd: number; shipping_usd: number; total_usd: number; lead_days: [number, number]; basis: string }
interface Placed { id: string; status: string; qty: number; total_usd: number; created_at: number }

const QTYS = [1, 10, 100]
const usd = (n: number) => `$${n.toFixed(2)}`
const EMPTY = { name: '', email: '', phone: '', line1: '', line2: '', city: '', region: '', postal: '', country: '', notes: '' }

export function OrderPanel({ projectId, name, ready }: { projectId: string; name: string; ready: boolean }) {
  const [open, setOpen] = useState(false)
  const [qty, setQty] = useState(1)
  const [f, setF] = useState(EMPTY)
  const [q, setQ] = useState<Quote | null>(null)
  const [quoteError, setQuoteError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [steps, setSteps] = useState<string[]>([])
  const [orders, setOrders] = useState<Placed[]>([])
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<{ id: string; quote: Quote } | null>(null)
  const uid = useId()

  useEffect(() => {
    if (!projectId) return
    fetch(`/api/projects/${projectId}/orders`).then((r) => (r.ok ? r.json() : { orders: [] })).then((b) => setOrders(b.orders ?? [])).catch(() => {})
  }, [projectId, done])

  useEffect(() => {
    setQ(null)
    setQuoteError(false)
    if (!open || !ready || done) return
    const controller = new AbortController()
    const t = window.setTimeout(async () => {
      try {
        const r = await fetch(`/api/projects/${projectId}/quote?qty=${qty}&country=${encodeURIComponent(f.country)}`, { signal: controller.signal })
        if (!r.ok) throw Error()
        const b = await r.json()
        if (!controller.signal.aborted) { setQ(b.quote); setSteps(b.steps) }
      } catch { if (!controller.signal.aborted) setQuoteError(true) }
    }, 250)
    return () => { window.clearTimeout(t); controller.abort() }
  }, [open, ready, projectId, qty, f.country, done, attempt])

  const set = (k: keyof typeof EMPTY) => (e: { target: { value: string } }) => { setF({ ...f, [k]: e.target.value }); setError(null) }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!q || sending || !ready) return
    const missing = (['name', 'email', 'line1', 'city', 'postal', 'country'] as const).filter((k) => !f[k].trim())
    if (missing.length) { setError(`Fill in ${missing.map((k) => LABEL[k].toLowerCase()).join(', ')}.`); return }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email.trim())) { setError('Enter a valid email address.'); return }
    setSending(true)
    setError(null)
    try {
      const res = await fetch(`/api/projects/${projectId}/orders`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ qty, name: f.name, email: f.email, phone: f.phone, notes: f.notes, address: { line1: f.line1, line2: f.line2, city: f.city, region: f.region, postal: f.postal, country: f.country } }),
      })
      const body = await res.json()
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`)
      setDone({ id: body.order.id, quote: body.order.quote })
      setSteps(body.steps)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setSending(false)
    }
  }

  const field = (k: keyof typeof EMPTY, opts: { type?: string; auto?: string; wide?: boolean; optional?: boolean } = {}) => (
    <div className={`order__field${opts.wide ? ' order__field--wide' : ''}`}>
      <label className="field-label" htmlFor={`${uid}-${k}`}>{LABEL[k]}{opts.optional && <span className="dim"> (optional)</span>}</label>
      <input id={`${uid}-${k}`} name={k} className="input" type={opts.type ?? 'text'} autoComplete={opts.auto} value={f[k]} onChange={set(k)} required={!opts.optional} />
    </div>
  )

  return (
    <section className="order" aria-labelledby={`${uid}-h`}>
      <div className="order__head">
        <div>
          <h2 id={`${uid}-h`} className="order__title">Have it made</h2>
          <p className="order__lead">We build {name} from this package (boards, parts, case, firmware), test it and ship it to you.</p>
        </div>
        {!open && !done && <button type="button" className="btn btn--primary btn--sm" disabled={!ready} onClick={() => setOpen(true)}>{ready ? 'Order it' : 'Finishing the design'}</button>}
      </div>
      {orders.length > 0 && !done && (
        <ul className="order__mine">{orders.map((o) => <li key={o.id}><span className="num">{o.id}</span> · {o.qty} unit{o.qty === 1 ? '' : 's'} · <span className="num">{usd(o.total_usd)}</span> · {o.status}</li>)}</ul>
      )}

      {done && (
        <div className="order__done" role="status">
          <p className="order__ok">Order <span className="num">{done.id}</span> received: {done.quote.qty} unit{done.quote.qty === 1 ? '' : 's'}, estimated <span className="num">{usd(done.quote.total_usd)}</span> delivered in {done.quote.lead_days[0]} to {done.quote.lead_days[1]} days.</p>
          <p className="order__note">Nothing has been charged. We email you the confirmed price after the design review; production starts once you approve it.</p>
          <ol className="order__steps">{steps.map((s) => <li key={s}>{s}</li>)}</ol>
        </div>
      )}

      {open && !done && (
        <form className="order__form" onSubmit={submit} noValidate>
          <fieldset disabled={sending} className="order__inputs">
          <div className="order__qty">
            <span className="field-label" id={`${uid}-q`}>Quantity</span>
            <div className="order__qtyrow">
              <div className="seg seg--small" role="radiogroup" aria-labelledby={`${uid}-q`}>
                {QTYS.map((n) => <button key={n} type="button" role="radio" aria-checked={qty === n} className="seg__btn" onClick={() => setQty(n)}>{n}</button>)}
              </div>
              <label className="visually-hidden" htmlFor={`${uid}-qn`}>Other quantity</label>
              <input id={`${uid}-qn`} className="input input--num" type="number" min={1} max={1000} value={qty} onChange={(e) => setQty(Math.min(1000, Math.max(1, Math.round(+e.target.value) || 1)))} />
            </div>
          </div>

          {quoteError ? <p role="alert" className="help help--error">Couldn’t load this estimate. <button type="button" className="btn btn--ghost btn--sm" onClick={() => setAttempt(a => a + 1)}>Retry</button></p>
            : !q && <p role="status" className="help">{ready ? 'Updating estimate…' : 'Waiting for the design to finish…'}</p>}
          {q && (
            <dl className="order__quote" aria-live="polite">
              <div><dt>Parts, boards, case</dt><dd className="num">{usd(q.build_usd)}</dd></div>
              <div><dt>Assembly and testing</dt><dd className="num">{usd(q.assembly_usd)}</dd></div>
              <div><dt>Shipping{f.country ? ` to ${f.country}` : ''}</dt><dd className="num">{usd(q.shipping_usd)}</dd></div>
              <div className="order__total"><dt>Total, {q.qty} unit{q.qty === 1 ? '' : 's'}</dt><dd className="num">{usd(q.total_usd)} <span className="dim">({usd(q.per_unit_usd)} each)</span></dd></div>
              <p className="order__note">{q.basis} Ships in {q.lead_days[0]} to {q.lead_days[1]} days.</p>
            </dl>
          )}

          <fieldset className="order__set">
            <legend className="order__legend">Ship to</legend>
            {field('name', { auto: 'name', wide: true })}
            {field('email', { type: 'email', auto: 'email' })}
            {field('phone', { type: 'tel', auto: 'tel', optional: true })}
            {field('line1', { auto: 'address-line1', wide: true })}
            {field('line2', { auto: 'address-line2', wide: true, optional: true })}
            {field('city', { auto: 'address-level2' })}
            {field('region', { auto: 'address-level1', optional: true })}
            {field('postal', { auto: 'postal-code' })}
            {field('country', { auto: 'country-name' })}
          </fieldset>
          <div className="order__field order__field--wide">
            <label className="field-label" htmlFor={`${uid}-notes`}>Notes for the maker <span className="dim">(optional)</span></label>
            <textarea id={`${uid}-notes`} className="input order__notes" value={f.notes} onChange={set('notes')} rows={2} placeholder="Switch type, keycap colour, a deadline..." />
          </div>
          </fieldset>
          {error && <p className="help help--error" role="alert">{error}</p>}
          <div className="order__actions">
            <button type="submit" className="btn btn--primary" disabled={sending || !ready || !q} aria-busy={sending}>{sending ? 'Sending' : 'Place order request'}</button>
            <button type="button" className="btn btn--ghost" disabled={sending} onClick={() => { setError(null); setOpen(false) }}>Cancel</button>
          </div>
          <p className="order__note">No payment now: you approve the final price by email first.</p>
        </form>
      )}
    </section>
  )
}

const LABEL: Record<keyof typeof EMPTY, string> = {
  name: 'Full name', email: 'Email', phone: 'Phone', line1: 'Address', line2: 'Apartment, suite', city: 'City',
  region: 'State or region', postal: 'Postal code', country: 'Country', notes: 'Notes',
}
