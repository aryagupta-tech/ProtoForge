'use client'

/**
 * What a clicked part is: its job, why it is there, what it costs and connects to, and every
 * catalog part that can replace it (one click swaps it and rebuilds only what changes).
 */
import { useEffect, useState } from 'react'
import type { Bom, Netlist, PartSelection } from '@/lib/schemas'

interface CatalogInfo { id: string; mpn: string; manufacturer: string; description: string; category: string; lcsc: string | null; datasheet_url: string | null; notes: string | null; dimensions_mm: { l: number; w: number; h: number }; verified: boolean }

const readable = (role: string) => role.split(' + ').map((t) => t.replace(/_/g, ' ')).join(' and ').replace(/^mcu$/i, 'microcontroller')

export function PartCard({ refDes, netlist, selection, bom, busy, onSwap, onClose }: {
  refDes: string
  netlist: Netlist | null
  selection: PartSelection | null
  bom: Bom | null
  busy: boolean
  onSwap: ((role: string, catalogId: string | null) => Promise<void>) | null
  onClose: () => void
}) {
  const comp = netlist?.components.find((c) => c.ref === refDes) ?? null
  const sel = selection?.parts.find((p) => p.ref === refDes) ?? null
  const catalogId = comp?.catalog_id ?? sel?.catalog_id ?? null
  const line = bom?.lines.find((l) => l.refs.includes(refDes)) ?? null
  const parent = sel?.parent ? selection?.parts.find((p) => p.ref === sel.parent) ?? null : null
  // The swappable role this part belongs to (support parts follow their parent's).
  const option = selection?.options?.find((o) => sel && o.role === sel.role) ?? null
  const [info, setInfo] = useState<CatalogInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<string | null>(null)

  useEffect(() => {
    setInfo(null)
    if (!catalogId) return
    let live = true
    fetch(`/api/catalog/${encodeURIComponent(catalogId)}`).then((r) => (r.ok ? r.json() : null)).then((j) => { if (live) setInfo(j) }).catch(() => {})
    return () => { live = false }
  }, [catalogId])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  async function swap(id: string | null) {
    if (!onSwap || !option) return
    setError(null); setPending(id ?? '__none')
    try { await onSwap(option.role, id) } catch (e) { setError((e as Error).message) } finally { setPending(null) }
  }

  const nets = (comp?.pins ?? []).filter((p) => p.net)
  const uniqueNets = [...new Set(nets.map((p) => p.net!))]

  return (
    <section className="pcard" aria-labelledby="pcard-h">
      <header className="pcard__head">
        <span className="pcard__ref num">{refDes}</span>
        <div className="pcard__titles">
          <h3 id="pcard-h" className="pcard__mpn">{comp?.mpn ?? info?.mpn ?? refDes}</h3>
          <p className="pcard__role">{sel ? readable(sel.role) : comp?.category ?? 'part'}{info ? ` · ${info.manufacturer}` : ''}</p>
        </div>
        <button type="button" className="pcard__close" aria-label="Close part card" onClick={onClose}>×</button>
      </header>

      {info?.description && <p className="pcard__desc">{info.description}</p>}
      {sel?.rationale && <p className="pcard__why"><span className="dim">Why: </span>{sel.rationale}</p>}
      {parent && <p className="pcard__why"><span className="dim">Supports </span>{parent.ref} ({readable(parent.role)}): it is added and removed with that part.</p>}

      <dl className="pcard__facts">
        <div><dt>Unit price</dt><dd className="num">{line ? `$${line.unit_usd.toFixed(2)}` : '–'}</dd></div>
        <div><dt>LCSC</dt><dd className="num">{line?.lcsc ?? info?.lcsc ?? 'not listed'}</dd></div>
        <div><dt>Size</dt><dd className="num">{info ? `${info.dimensions_mm.l} x ${info.dimensions_mm.w} x ${info.dimensions_mm.h} mm` : '–'}</dd></div>
        <div><dt>Footprint</dt><dd className="num">{line?.footprint ?? '–'}</dd></div>
      </dl>
      {(info?.datasheet_url || (line && !line.verified)) && (
        <p className="pcard__links">
          {info?.datasheet_url && <a href={info.datasheet_url} target="_blank" rel="noreferrer">Datasheet</a>}
          {line && !line.verified && <span className="pcard__flag">price and pins still to confirm against the datasheet</span>}
        </p>
      )}

      {uniqueNets.length > 0 && (
        <details className="pcard__fold">
          <summary>Connections <span className="num quiet">{nets.length} pins, {uniqueNets.length} nets</span></summary>
          <ul className="pcard__pins">
            {nets.map((p) => <li key={p.number}><span className="num">{p.name}</span><span className="dim">→</span><span className="num">{p.net}</span></li>)}
          </ul>
        </details>
      )}

      <div className="pcard__alts">
        <h4>Replacements</h4>
        {option && option.choices.length > 1 ? (
          <ul>
            {option.choices.map((c) => {
              const current = (option.current ?? option.model_pick) === c.id
              return (
                <li key={c.id} className={current ? 'is-current' : undefined}>
                  <div>
                    <span className="pcard__altmpn">{c.mpn}</span>
                    <span className="pcard__altdesc">{c.description}</span>
                  </div>
                  <span className="num">${c.unit_usd.toFixed(2)}</span>
                  {current
                    ? <span className="pcard__tag">In use</span>
                    : <button type="button" className="btn btn--ghost btn--sm" disabled={busy || !onSwap || pending !== null} aria-busy={pending === c.id} onClick={() => swap(c.id)}>{pending === c.id ? 'Swapping' : 'Use this'}</button>}
                </li>
              )
            })}
          </ul>
        ) : (
          <p className="custom__hint">{parent ? `Follows ${parent.ref}: swap that part and this one changes with it.` : option ? 'No other catalog part does this job yet.' : 'Added by a design rule (power, protection or support); it has no alternatives here.'}</p>
        )}
        {option?.removable && option.current !== null && onSwap && (
          <button type="button" className="btn btn--ghost btn--sm pcard__remove" disabled={busy || pending !== null} onClick={() => swap(null)}>Leave this part out</button>
        )}
        {error && <p className="help help--error" role="alert">{error}</p>}
      </div>
    </section>
  )
}
