'use client'

/**
 * Block schematic built from the real netlist. Part cards appear as the parts stage
 * finishes; pins, net tags and wires draw in when the netlist arrives. Power nets
 * (GND, 3V3, VBUS) are labels, every other net that spans two cards is a wire.
 */
import { useLayoutEffect, useRef, useState } from 'react'
import type { Netlist, PartSelection } from '@/lib/schemas'

type Pin = { number: string; name: string; net: string | null }
interface Card { ref: string; title: string; role: string; parent: string | null; pins: Pin[] | null; source: 'llm' | 'rule' | 'user' | null; value: string | null }

const POWER = new Set(['GND', '3V3', 'VBUS'])
const NET_COLORS = 6

function column(role: string) {
  if (role === 'mcu') return 1
  if (role === 'power input' || role === '3.3 V regulator') return 0
  return 2
}

/** Stable colour slot per signal net. */
function netSlot(net: string, order: string[]) {
  const i = order.indexOf(net)
  return (i < 0 ? 0 : i % NET_COLORS) + 1
}

function cardsFrom(sel: PartSelection, net: Netlist | null): Card[] {
  const byRef = new Map(net?.components.map((c) => [c.ref, c]) ?? [])
  return sel.parts.map((p) => {
    const c = byRef.get(p.ref)
    return {
      ref: p.ref, title: c?.value ? `${c.value} ${c.category}` : c?.mpn ?? p.catalog_id, role: p.role.replace(/_/g, ' ').replace(/\bco2\b/i, 'CO2').replace(/ \+ /g, ' and '), parent: p.parent, source: p.source,
      value: c?.value ?? null, pins: c ? c.pins : null,
    }
  })
}

export function Schematic({ selection, netlist }: { selection: PartSelection; netlist: Netlist | null }) {
  const cards = cardsFrom(selection, netlist)
  const mains = cards.filter((c) => !c.parent)
  const kids = (ref: string) => cards.filter((c) => c.parent === ref)
  const cols: Card[][] = [[], [], []]
  for (const c of mains) cols[column(c.role)].push(c)
  const signalNets = netlist ? netlist.nets.filter((n) => !POWER.has(n.name)).map((n) => n.name) : []
  // A net gets a wire only when it joins two different cards (support parts belong to their parent's card).
  const cardOf = new Map(cards.map((c) => [c.ref, c.parent ?? c.ref]))
  const wired = new Set(
    (netlist?.nets ?? []).filter((n) => new Set(n.connections.map((x) => cardOf.get(x.ref))).size > 1).map((n) => n.name),
  )

  const wrap = useRef<HTMLDivElement>(null)
  const [paths, setPaths] = useState<{ d: string; slot: number; key: string }[]>([])
  const [size, setSize] = useState({ w: 0, h: 0 })

  useLayoutEffect(() => {
    const el = wrap.current
    if (!el || !netlist) { setPaths([]); return }
    const measure = () => {
      const box = el.getBoundingClientRect()
      setSize({ w: el.scrollWidth, h: el.scrollHeight })
      const dots = [...el.querySelectorAll<HTMLElement>('[data-net]')]
      const byNet = new Map<string, HTMLElement[]>()
      for (const d of dots) byNet.set(d.dataset.net!, [...(byNet.get(d.dataset.net!) ?? []), d])
      const out: { d: string; slot: number; key: string }[] = []
      for (const [name, ds] of byNet) {
        const cardsOnNet = new Set(ds.map((d) => d.dataset.card))
        if (cardsOnNet.size < 2) continue
        const hub = ds.find((d) => d.dataset.col === '1') ?? ds[0]
        const hr = hub.getBoundingClientRect()
        const hx = hr.left + hr.width / 2 - box.left
        const hy = hr.top + hr.height / 2 - box.top
        for (const d of ds) {
          if (d === hub || d.dataset.card === hub.dataset.card) continue
          const r = d.getBoundingClientRect()
          const x = r.left + r.width / 2 - box.left
          const y = r.top + r.height / 2 - box.top
          const c = Math.max(24, Math.abs(x - hx) / 2)
          const dir = x > hx ? 1 : -1
          out.push({ key: `${name}-${d.dataset.card}-${d.dataset.pin}`, slot: netSlot(name, signalNets), d: `M ${hx} ${hy} C ${hx + dir * c} ${hy}, ${x - dir * c} ${y}, ${x} ${y}` })
        }
      }
      setPaths(out)
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [netlist, selection])

  return (
    <div className="sch" aria-label="Schematic">
      <div className="sch__canvas" ref={wrap}>
        <svg className="sch__wires" width={size.w} height={size.h} aria-hidden="true">
          {paths.map((p, i) => (
            <path key={p.key} d={p.d} pathLength={1} className={`sch__wire net-${p.slot}`} style={{ animationDelay: `${300 + i * 45}ms` }} />
          ))}
        </svg>
        {cols.map((col, ci) => (
          <div key={ci} className="sch__col" data-col={ci}>
            <p className="sch__colhead">{['Power in', 'Microcontroller', 'Sensing, display and output'][ci]}</p>
            {col.map((c, i) => (
              <article key={c.ref} className="node" style={{ animationDelay: `${(ci * 3 + i) * 70}ms` }}>
                <header className="node__head">
                  <span className="node__ref num">{c.ref}</span>
                  <span className="node__title">{c.title}</span>
                  {c.source === 'llm' && <span className="node__by">picked by model</span>}
                  {c.source === 'user' && <span className="node__by">your choice</span>}
                </header>
                <p className="node__role">{c.role}</p>
                {c.pins && (
                  <ul className={`node__pins node__pins--${ci === 0 ? 'right' : ci === 2 ? 'left' : 'split'}`}>
                    {c.pins.filter((p) => p.net).map((p) => {
                      const side = ci === 0 ? 'right' : ci === 2 ? 'left' : POWER.has(p.net!) || /^(EN|USB_|CC)/.test(p.net!) ? 'left' : 'right'
                      const power = POWER.has(p.net!)
                      return (
                        <li key={p.number} className={`pin pin--${side}`}>
                          {!power && wired.has(p.net!) && <span className={`pin__dot net-${netSlot(p.net!, signalNets)}`} data-net={p.net!} data-card={c.ref} data-pin={p.number} data-col={ci} />}
                          <span className="pin__name">{p.name}</span>
                          <span className={`net-tag ${power ? 'net-tag--power' : `net-${netSlot(p.net!, signalNets)}`}`}>{p.net}</span>
                        </li>
                      )
                    })}
                  </ul>
                )}
                {kids(c.ref).length > 0 && (
                  <ul className="node__kids">
                    {kids(c.ref).map((k) => (
                      <li key={k.ref}>
                        <span className="num">{k.ref}</span>
                        <span>{k.value ?? k.title.split(' ')[0]}</span>
                        <span className="node__kidnets">{k.pins ? k.pins.map((p) => p.net ?? 'open').join(' to ') : ''}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </article>
            ))}
          </div>
        ))}
      </div>
      {!netlist && <p className="quiet sch__note">Parts are placed. Pins and wires appear once the netlist is built.</p>}
    </div>
  )
}
