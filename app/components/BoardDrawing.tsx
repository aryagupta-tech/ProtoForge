'use client'

/**
 * The board as an engineering drawing, built from the real BoardGeometry (mm, y up):
 * outline, mounting holes with a callout, every footprint with its ref, edge features,
 * and dimension lines. Annotations are the accent; everything else is hairline ink.
 */
import type { BoardGeometry } from '@/lib/schemas'

const PAD = 14 // mm of margin for dimension lines and callouts

const FEATURE_LABEL: Record<string, string> = {
  usb_c: 'USB-C', display_window: 'Display', vent: 'Sensor vent', buzzer: 'Buzzer', button: 'Key', led: 'LED',
  optical: 'Optical window', pir: 'PIR dome', cable: 'Cable exit', header: 'Header',
}

export function BoardDrawing({ board }: { board: BoardGeometry }) {
  const W = board.outline.width
  const H = board.outline.height
  const vbW = W + PAD * 2
  const vbH = H + PAD * 2
  const X = (x: number) => PAD + x
  const Y = (y: number) => PAD + (H - y) // flip: drawing y grows downward
  const holes = board.mounting_holes
  const h0 = holes[holes.length - 1]
  const features = new Map(board.edge_features.map((f) => [f.ref, f]))

  return (
    <svg className="drawing" viewBox={`0 0 ${vbW} ${vbH}`} role="img" aria-label={`Board drawing, ${W} by ${H} millimetres`}>
      <defs>
        <marker id="dim-arrow" viewBox="0 0 6 6" refX="3" refY="3" markerWidth="4" markerHeight="4" orient="auto-start-reverse">
          <path d="M0 0 L6 3 L0 6 z" className="drawing__arrowhead" />
        </marker>
      </defs>

      <rect x={X(0)} y={Y(H)} width={W} height={H} rx={0.8} pathLength={1} className="drawing__outline" />

      {board.components.map((c, i) => {
        const f = features.get(c.ref)
        const w = Math.max(0.8, c.size.w - 0.6)
        const h = Math.max(0.6, c.size.h - 0.6)
        return (
          <g key={c.ref} className={f ? 'drawing__part drawing__part--feature' : 'drawing__part'} style={{ animationDelay: `${400 + i * 35}ms` }}>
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

      <text x={X(0)} y={Y(H) - 4} className="drawing__title">{`Top view, ${board.components.length} parts, 2 layers, 1.6 mm FR-4`}</text>
    </svg>
  )
}
