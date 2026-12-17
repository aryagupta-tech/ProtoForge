'use client'

/**
 * Devices made in this browser. The list of ids lives in this browser only (no accounts);
 * names and status come from the server for exactly those ids.
 */
import { useEffect, useState } from 'react'

const KEY = 'pf-devices'

export function rememberDevice(id: string) {
  try {
    const ids = JSON.parse(localStorage.getItem(KEY) ?? '[]') as string[]
    localStorage.setItem(KEY, JSON.stringify([id, ...ids.filter((x) => x !== id)].slice(0, 30)))
  } catch { /* storage blocked: the list just stays empty */ }
}

function forget(id: string) {
  try {
    const ids = JSON.parse(localStorage.getItem(KEY) ?? '[]') as string[]
    localStorage.setItem(KEY, JSON.stringify(ids.filter((x) => x !== id)))
  } catch { /* ignore */ }
}

interface Device { id: string; name: string; summary: string; status: string; created_at: number; edits: number; unit_usd: number | null }

export function MyDevices({ onOpen }: { onOpen: (id: string) => void }) {
  const [devices, setDevices] = useState<Device[] | null>(null)
  useEffect(() => {
    let ids: string[] = []
    try { ids = JSON.parse(localStorage.getItem(KEY) ?? '[]') } catch { /* blocked */ }
    if (!ids.length) { setDevices([]); return }
    fetch(`/api/projects?ids=${ids.join(',')}`).then((r) => (r.ok ? r.json() : { projects: [] }))
      .then((b: { projects: Device[] }) => setDevices(ids.map((id) => b.projects.find((p) => p.id === id)).filter((p): p is Device => !!p)))
      .catch(() => setDevices([]))
  }, [])
  if (!devices?.length) return null
  return (
    <section className="mine" aria-labelledby="mine-h">
      <h2 id="mine-h" className="mine__title">Your devices</h2>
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
