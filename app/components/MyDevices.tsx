'use client'

/**
 * Devices made in this browser. The list of ids lives in this browser only (no accounts);
 * names and status come from the server for exactly those ids.
 */
import { useEffect, useState } from 'react'

const KEY = 'pf-devices'

function savedIds(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(ids) ? ids.filter(id => typeof id === 'string' && /^[0-9a-f]{8}$/.test(id)).slice(0, 30) : []
  } catch { return [] }
}

export function rememberDevice(id: string) {
  try {
    const ids = savedIds()
    localStorage.setItem(KEY, JSON.stringify([id, ...ids.filter((x) => x !== id)].slice(0, 30)))
  } catch { /* storage blocked: the list just stays empty */ }
}

function forget(id: string) {
  try {
    const ids = savedIds()
    localStorage.setItem(KEY, JSON.stringify(ids.filter((x) => x !== id)))
  } catch { /* ignore */ }
}

interface Device { id: string; name: string; summary: string; status: string; created_at: number; edits: number; unit_usd: number | null }

export function MyDevices({ onOpen }: { onOpen: (id: string) => void }) {
  const [devices, setDevices] = useState<Device[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const ids = savedIds()
    if (!ids.length) { setDevices([]); return }
    const controller = new AbortController()
    setFailed(false)
    fetch(`/api/projects?ids=${ids.join(',')}`, { signal: controller.signal })
      .then(r => { if (!r.ok) throw Error(); return r.json() })
      .then((b: { projects: Device[] }) => setDevices(ids.map(id => b.projects.find(p => p.id === id)).filter((p): p is Device => !!p)))
      .catch(() => { if (!controller.signal.aborted) setFailed(true) })
    return () => controller.abort()
  }, [attempt])
  if (failed) return <p role="alert">Couldn’t load devices. <button className="btn btn--ghost btn--sm" onClick={() => setAttempt(n => n + 1)}>Retry</button></p>
  if (!devices) return <p role="status">Loading devices…</p>
  if (!devices.length) return <p className="quiet">No devices yet. Designs you create in this browser will appear here.</p>
  return (
    <section className="mine" aria-label="Saved in this browser">
      <ul className="mine__list">
        {devices.map((d) => (
          <li key={d.id} className="mine__item">
            <button type="button" className="mine__open" onClick={() => onOpen(d.id)}>
              <span className="mine__name">{d.name}</span>
              <span className="mine__meta">
                {d.status === 'ok' ? 'ready' : d.status === 'running' ? 'building' : d.status === 'needs_input' ? 'waiting for you' : 'stopped'}
                {d.unit_usd != null && <> · <span className="num">${d.unit_usd.toFixed(2)}</span></>}
                {d.edits > 0 && <> · {d.edits} edit{d.edits === 1 ? '' : 's'}</>}
                {' · '}{new Date(d.created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
              </span>
            </button>
            <button type="button" className="mine__forget" aria-label={`Remove ${d.name} from this list`} onClick={() => { forget(d.id); setDevices(devices.filter((x) => x.id !== d.id)) }}>Remove</button>
          </li>
        ))}
      </ul>
    </section>
  )
}
