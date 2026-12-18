'use client'

/**
 * The board as an engineering drawing, built from the real BoardGeometry (mm, y up):
 * outline, routed copper (top layer bright, bottom layer dim, pads, vias, plated holes),
 * mounting holes with a callout, every footprint with its ref, edge features and dimension
 * lines. Parts are buttons when `onSelect` is given: clicking one opens its part card.
 */
import type { BoardGeometry, Copper } from '@/lib/schemas'

const PAD = 14 // mm of margin for dimension lines and callouts

const FEATURE_LABEL: Record<string, string> = {
  usb_c: 'USB-C', display_window: 'Display', vent: 'Sensor vent', buzzer: 'Buzzer', button: 'Key', led: 'LED',
  optical: 'Optical window', pir: 'PIR dome', cable: 'Cable exit', header: 'Header',
}

export type CopperLayers = 'both' | 'top' | 'bottom' | 'none'

export function BoardDrawing({ board, copper, layers = 'both', thickness = 1.6, selected, onSelect }: {
  board: BoardGeometry
  copper?: Copper | null
  layers?: CopperLayers
  thickness?: number
  selected?: string | null
  onSelect?: (ref: string) => void
}) {
  const W = board.outline.width
  const H = board.outline.height
  const vbW = W + PAD * 2
  const vbH = H + PAD * 2
  const X = (x: number) => PAD + x
  const Y = (y: number) => PAD + (H - y) // flip: drawing y grows downward
  const holes = board.mounting_holes
  const h0 = holes[holes.length - 1]
  const features = new Map(board.edge_features.map((f) => [f.ref, f]))
  const showTop = layers === 'both' || layers === 'top'
  const showBottom = layers === 'both' || layers === 'bottom'
  const path = (p: number[]) => { let d = `M${X(p[0])} ${Y(p[1])}`; for (let i = 2; i < p.length; i += 2) d += `L${X(p[i])} ${Y(p[i + 1])}`; return d }

  return (
    <svg className="drawing" viewBox={`0 0 ${vbW} ${vbH}`} role="img" aria-label={`Board drawing, ${W} by ${H} millimetres${copper ? `, ${copper.tracks.length} copper tracks` : ''}`}>
      <defs>
        <marker id="dim-arrow" viewBox="0 0 6 6" refX="3" refY="3" markerWidth="4" markerHeight="4" orient="auto-start-reverse">
          <path d="M0 0 L6 3 L0 6 z" className="drawing__arrowhead" />
        </marker>
      </defs>

      <rect x={X(0)} y={Y(H)} width={W} height={H} rx={0.8} pathLength={1} className="drawing__outline" />

      {copper && layers !== 'none' && (
        <g className="cu" aria-hidden="true">
          {showBottom && <g className="cu__bottom">{copper.tracks.filter((t) => t.l === 1).map((t, i) => <path key={i} d={path(t.p)} strokeWidth={t.w} />)}</g>}
          {showTop && <g className="cu__top">{copper.tracks.filter((t) => t.l === 0).map((t, i) => <path key={i} d={path(t.p)} strokeWidth={t.w} />)}</g>}
          <g className="cu__pads">
            {copper.pads.filter((p) => (p[4] === 0 ? showTop : showBottom)).map(([x, y, w, h, , round], i) => (
              <rect key={i} x={X(x - w / 2)} y={Y(y + h / 2)} width={w} height={h} rx={round ? Math.min(w, h) / 2 : 0.08} />
            ))}
            {copper.holes.map(([x, y, od, id], i) => (
              <g key={i}><circle cx={X(x)} cy={Y(y)} r={od / 2} /><circle cx={X(x)} cy={Y(y)} r={id / 2} className="cu__drill" /></g>
            ))}
          </g>
          <g className="cu__vias">
            {copper.vias.map(([x, y, d], i) => <g key={i}><circle cx={X(x)} cy={Y(y)} r={d / 2} /><circle cx={X(x)} cy={Y(y)} r={d / 4} className="cu__drill" /></g>)}
          </g>
        </g>
      )}

      {board.components.map((c, i) => {
        const f = features.get(c.ref)
        const w = Math.max(0.8, c.size.w - 0.6)
        const h = Math.max(0.6, c.size.h - 0.6)
        const cls = ['drawing__part', f && 'drawing__part--feature', onSelect && 'drawing__part--pick', selected === c.ref && 'drawing__part--on', copper && layers !== 'none' && 'drawing__part--cu'].filter(Boolean).join(' ')
        return (
          <g key={c.ref} className={cls} style={{ animationDelay: `${400 + i * 35}ms` }}
            {...(onSelect ? {
              role: 'button', tabIndex: 0, 'aria-label': `${c.ref}: show part`, 'aria-pressed': selected === c.ref,
              onClick: () => onSelect(c.ref),
              onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(c.ref) } },
            } : {})}>
            <rect x={X(c.center.x - w / 2)} y={Y(c.center.y + h / 2)} width={w} height={h} rx={0.3} />
            {w > 3 && h > 2 && <text x={X(c.center.x)} y={Y(c.center.y) + 0.8} className="drawing__ref">{c.ref}</text>}
          </g>
        )
      })}

      {holes.map((h, i) => (
        <g key={i} className="drawing__hole">
          <circle cx={X(h.center.x)} cy={Y(h.center.y)} r={h.diameter / 2} />
          <path d={`M${X(h.center.x) - h.diameter} ${Y(h.center.y)} H${X(h.center.x) + h.diameter} M${X(h.center.x)} ${Y(h.center.y) - h.diameter} V${Y(h.center.y) + h.diameter}`} className="drawing__centerline" />
        </g>
      ))}

      {/* hole callout */}
      {h0 && (
        <g className="drawing__note">
          <path d={`M${X(h0.center.x) + 1.4} ${Y(h0.center.y) - 1.4} L${X(W) + 3} ${Y(H) - 4} H${X(W) + 9}`} />
          <text x={X(W) + 3.2} y={Y(H) - 5}>{`${holes.length}x Ø${h0.diameter} M3`}</text>
        </g>
      )}

      {/* edge and face features */}
      {board.edge_features.map((f) => {
        const label = FEATURE_LABEL[f.kind] ?? f.kind
        if (f.edge === 'left') {
          const y = Y(f.center.y)
          return (
            <g key={f.ref} className="drawing__note">
              <path d={`M${X(0) - 1} ${y} H${X(0) - 7}`} markerEnd="url(#dim-arrow)" />
              <text x={X(0) - 7.5} y={y - 1.2} textAnchor="end">{label}</text>
            </g>
          )
        }
        return null
      })}

      {/* dimensions */}
      <g className="drawing__dim">
        <path d={`M${X(0)} ${Y(0) + 2} V${Y(0) + 8} M${X(W)} ${Y(0) + 2} V${Y(0) + 8}`} className="drawing__ext" />
        <path d={`M${X(0)} ${Y(0) + 6.5} H${X(W)}`} markerStart="url(#dim-arrow)" markerEnd="url(#dim-arrow)" />
        <text x={X(W / 2)} y={Y(0) + 5.4} textAnchor="middle">{W.toFixed(1)}</text>
        <path d={`M${X(W) + 2} ${Y(0)} H${X(W) + 8} M${X(W) + 2} ${Y(H)} H${X(W) + 8}`} className="drawing__ext" />
        <path d={`M${X(W) + 6.5} ${Y(0)} V${Y(H)}`} markerStart="url(#dim-arrow)" markerEnd="url(#dim-arrow)" />
        <text x={X(W) + 7.6} y={Y(H / 2)} transform={`rotate(-90 ${X(W) + 7.6} ${Y(H / 2)})`} textAnchor="middle" dy="-0.6">{H.toFixed(1)}</text>
      </g>

      <text x={X(0)} y={Y(H) - 4} className="drawing__title">{`Top view, ${board.components.length} parts, 2 layers, ${thickness.toFixed(1)} mm FR-4`}</text>
    </svg>
  )
}
