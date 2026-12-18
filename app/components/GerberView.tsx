'use client'

/**
 * Renders the Gerber and drill files the fab will receive, parsed back in the browser, so what
 * you see is what gets manufactured (not a re-drawing of the design). Handles the RS-274X subset
 * the generator writes: circle, rectangle and pill apertures; flashes (D03), strokes (D01), moves (D02).
 */
import { useEffect, useMemo, useState } from 'react'
import { parseGerber, type Prim, type Layer } from '../gerber'

function parseDrill(text: string) {
  const tools = new Map<string, number>()
  const holes: { x: number; y: number; d: number }[] = []
  let d = 0.3
  for (const line of text.split('\n')) {
    const t = /^T(\d+)C([\d.]+)/.exec(line)
    if (t) { tools.set(t[1], Number(t[2])); continue }
    const sel = /^T(\d+)$/.exec(line.trim())
    if (sel) { d = tools.get(sel[1]) ?? d; continue }
    const p = /^X(-?[\d.]+)Y(-?[\d.]+)/.exec(line)
    if (p) holes.push({ x: Number(p[1]), y: Number(p[2]), d })
  }
  return holes
}

const LAYERS = [
  { key: 'B_Cu', label: 'Bottom copper', cls: 'gb-bcu' },
  { key: 'F_Cu', label: 'Top copper', cls: 'gb-fcu' },
  { key: 'F_Mask', label: 'Mask openings', cls: 'gb-mask' },
  { key: 'F_SilkScreen', label: 'Silkscreen', cls: 'gb-silk' },
  { key: 'drill', label: 'Drills', cls: 'gb-drill' },
  { key: 'Edge_Cuts', label: 'Outline', cls: 'gb-edge' },
] as const

function Prims({ layer }: { layer: Layer }) {
  return (
    <>
      {layer.prims.map((p, i) =>
        p.t === 'line'
          ? <line key={i} x1={p.x1} y1={-p.y1} x2={p.x2} y2={-p.y2} strokeWidth={p.w} />
          : p.ap.kind === 'C'
          ? <circle key={i} cx={p.x} cy={-p.y} r={p.ap.d / 2} />
          : <rect key={i} x={p.x - p.ap.w / 2} y={-p.y - p.ap.h / 2} width={p.ap.w} height={p.ap.h} rx={p.ap.r} />)}
    </>
  )
}

export function GerberView({ projectId }: { projectId: string }) {
  const [files, setFiles] = useState<{ gerbers: Record<string, string>; drill: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [on, setOn] = useState<Record<string, boolean>>({ B_Cu: true, F_Cu: true, F_Mask: false, F_SilkScreen: true, drill: true, Edge_Cuts: true })
  useEffect(() => {
    let live = true
    fetch(`/api/projects/${projectId}/artifacts/pcb`).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((a) => { if (live) setFiles({ gerbers: a.gerbers ?? {}, drill: a.drill ?? '' }) })
      .catch((e) => { if (live) setError((e as Error).message) })
    return () => { live = false }
  }, [projectId])
  const parsed = useMemo(() => {
    if (!files) return null
    const layers = Object.fromEntries(Object.entries(files.gerbers).map(([k, v]) => [k, parseGerber(v)]))
    return { layers, holes: parseDrill(files.drill) }
  }, [files])
  if (error) return <div className="view__wait">The fabrication files could not be loaded ({error}).</div>
  if (!parsed) return <div className="view__wait"><span className="pulse" aria-hidden="true" />Reading the Gerber files</div>
  const edge = parsed.layers.Edge_Cuts?.prims.filter((p): p is Extract<Prim, { t: 'line' }> => p.t === 'line') ?? []
  const xs = edge.flatMap((l) => [l.x1, l.x2]), ys = edge.flatMap((l) => [l.y1, l.y2])
  const [minX, maxX, minY, maxY] = xs.length ? [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)] : [-50, 50, -50, 50]
  const pad = 2
  const count = Object.values(parsed.layers).reduce((s, l) => s + l.prims.length, 0)
  return (
    <div className="gerber">
      <div className="gerber__toggles" role="group" aria-label="Layers">
        {LAYERS.filter((l) => l.key === 'drill' || parsed.layers[l.key]).map((l) => (
          <label key={l.key} className={`gerber__toggle ${l.cls}`}>
            <input type="checkbox" checked={!!on[l.key]} onChange={(e) => setOn({ ...on, [l.key]: e.target.checked })} />
            <span className="gerber__swatch" aria-hidden="true" />{l.label}
          </label>
        ))}
      </div>
      <svg className="gerber__svg" viewBox={`${minX - pad} ${-maxY - pad} ${maxX - minX + 2 * pad} ${maxY - minY + 2 * pad}`} role="img" aria-label="Gerber layers as manufactured">
        <rect className="gerber__substrate" x={minX} y={-maxY} width={maxX - minX} height={maxY - minY} />
        {LAYERS.map((l) => {
          if (!on[l.key]) return null
          if (l.key === 'drill') return <g key={l.key} className={l.cls}>{parsed.holes.map((h, i) => <circle key={i} cx={h.x} cy={-h.y} r={h.d / 2} />)}</g>
          const layer = parsed.layers[l.key]
          return layer ? <g key={l.key} className={l.cls}><Prims layer={layer} /></g> : null
        })}
      </svg>
      <p className="view__caption"><span className="dim">{Object.keys(parsed.layers).length} Gerber layers and a drill file, {count.toLocaleString()} shapes, {parsed.holes.length} holes,</span> parsed back from the files in the package.</p>
    </div>
  )
}
