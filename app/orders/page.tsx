'use client'

/** The maker's order inbox: every order request with its contact, quote and the frozen package. Needs the admin token. */
import { Logo } from '../components/Logo'
import { useState, type FormEvent } from 'react'

interface Order {
  id: string; project_id: string; qty: number; status: string; created_at: number
  contact: { name: string; email: string; phone: string; notes: string; address: { line1: string; line2: string; city: string; region: string; postal: string; country: string } }
  quote: { total_usd: number; per_unit_usd: number; lead_days: [number, number] }
  snapshot: { name: string; package_zip: string; custom: { enclosure?: { color?: string }; board?: { mask?: string } } }
}

export default function Orders() {
  const [token, setToken] = useState('')
  const [orders, setOrders] = useState<Order[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  async function load(e: FormEvent) {
    e.preventDefault()
    setError(null)
    const r = await fetch('/api/orders', { headers: { 'x-admin-token': token.trim() } }).catch(() => null)
    if (!r) { setError('Could not reach the order inbox. Check your connection and retry.'); return }
    if (!r.ok) { setOrders(null); setError('That token does not open the order inbox.'); return }
    setOrders((await r.json()).orders)
  }
  return (
    <main className="inbox">
      <header className="inbox__head">
        <a href="/" className="inbox__home"><Logo /></a>
        <h1 className="inbox__title">Orders</h1>
      </header>
      {!orders && (
        <form className="inbox__login" onSubmit={load}>
          <label className="field-label" htmlFor="tok">Admin token</label>
          <input id="tok" className="input" type="password" autoComplete="current-password" value={token} onChange={(e) => setToken(e.target.value)} />
          <button type="submit" className="btn btn--primary">Open inbox</button>
          {error && <p className="help help--error" role="alert">{error}</p>}
        </form>
      )}
      {orders && (orders.length === 0 ? <p className="dim">No orders yet.</p> : (
        <ul className="inbox__list">
          {orders.map((o) => (
            <li key={o.id} className="inbox__item">
              <div className="inbox__row">
                <span className="num">{o.id}</span>
                <strong>{o.qty} x {o.snapshot.name}</strong>
                <span className="num">${o.quote.total_usd.toFixed(2)}</span>
                <span className="dim">{o.status} · {new Date(o.created_at).toLocaleString()}</span>
              </div>
              <p className="inbox__addr">{o.contact.name} · <a href={`mailto:${o.contact.email}`}>{o.contact.email}</a>{o.contact.phone && <> · {o.contact.phone}</>}<br />
                {[o.contact.address.line1, o.contact.address.line2, o.contact.address.city, o.contact.address.region, o.contact.address.postal, o.contact.address.country].filter(Boolean).join(', ')}</p>
              {o.contact.notes && <p className="inbox__notes">{o.contact.notes}</p>}
              <p className="inbox__links">
                <a href={`/?p=${o.project_id}&view=case`}>Open the design</a>
                <a href={`/api/blobs/${o.snapshot.package_zip}`} download={`${o.id}.zip`}>Package as ordered</a>
                <span className="dim">case {o.snapshot.custom?.enclosure?.color ?? 'black'}, mask {o.snapshot.custom?.board?.mask ?? 'green'}, ships in {o.quote.lead_days[0]} to {o.quote.lead_days[1]} days</span>
              </p>
            </li>
          ))}
        </ul>
      ))}
    </main>
  )
}
