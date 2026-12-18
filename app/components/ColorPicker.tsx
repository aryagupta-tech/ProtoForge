'use client'

/**
 * Case colour: a filament swatch, any colour on the spectrum (hue strip, shade, or an exact
 * hex), or a gradient of 2 to 5 stops. The value is a filament name, "#rrggbb" or
 * "grad:#a>#b[>#c...]" (see lib/schemas/custom.ts).
 */
import { useEffect, useState } from 'react'
import { FILAMENTS, GRADIENTS, caseStops, type Filament } from '@/lib/schemas'

const css = (stops: string[]) => stops.length === 1 ? stops[0] : `linear-gradient(90deg, ${stops.join(', ')})`

function hexToHsl(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16)
  const r = (n >> 16 & 255) / 255, g = (n >> 8 & 255) / 255, b = (n & 255) / 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2
  if (max === min) return [0, 0, l * 100]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [h * 60, s * 100, l * 100]
}
function hslToHex(h: number, s: number, l: number): string {
  s /= 100; l /= 100
  const k = (n: number) => (n + h / 30) % 12
  const a = s * Math.min(l, 1 - l)
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))
  return '#' + [f(0), f(8), f(4)].map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('')
}

/** Short label: a filament name, a hex, a preset gradient's name, or "Gradient, 3 colours". */
function label(v: string) {
  const preset = Object.entries(GRADIENTS).find(([, g]) => g === v)?.[0]
  if (preset) return `${preset[0].toUpperCase()}${preset.slice(1)} gradient`
  const s = caseStops(v)
  if (s.length > 1) return `Gradient, ${s.length} colours`
  return v in FILAMENTS ? v[0].toUpperCase() + v.slice(1) : s[0]
}

export function ColorPicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const stops = caseStops(value)
  const [mode, setMode] = useState<'solid' | 'gradient'>(stops.length > 1 ? 'gradient' : 'solid')
  useEffect(() => setMode(caseStops(value).length > 1 ? 'gradient' : 'solid'), [value])
  const [h, s, l] = hexToHsl(stops[0])
  const setStop = (i: number, hex: string) => onChange('grad:' + stops.map((x, j) => (j === i ? hex : x)).join('>'))

  return (
    <div className="cpick">
      <div className="cpick__head">
        <span className="cpick__preview" style={{ background: css(stops) }} aria-hidden="true" />
        <span className="cpick__name">{label(value)}</span>
        <div className="seg seg--small" role="radiogroup" aria-label="Colour type">
          {(['solid', 'gradient'] as const).map((m) => (
            <button key={m} type="button" role="radio" aria-checked={mode === m} className="seg__btn"
              onClick={() => { setMode(m); if (m === 'gradient' && stops.length === 1) onChange(GRADIENTS.sunset); if (m === 'solid' && stops.length > 1) onChange(stops[0]) }}>
              {m === 'solid' ? 'Solid' : 'Gradient'}
            </button>
          ))}
        </div>
      </div>

      {mode === 'solid' ? (
        <>
          <div className="swatches" role="radiogroup" aria-label="Filament colours">
            {(Object.keys(FILAMENTS) as Filament[]).map((f) => (
              <button key={f} type="button" role="radio" aria-checked={value === f} aria-label={f} title={f} className="swatch"
                style={{ background: FILAMENTS[f] }} onClick={() => onChange(f)} />
            ))}
          </div>
          <label className="cpick__slider">
            <span>Hue</span>
            <input type="range" min={0} max={359} value={Math.round(h)} className="cpick__range cpick__range--hue"
              onChange={(e) => onChange(hslToHex(+e.target.value, Math.max(s, 55), l < 8 || l > 92 ? 50 : l))} />
          </label>
          <label className="cpick__slider">
            <span>Shade</span>
            <input type="range" min={6} max={94} value={Math.round(l)} className="cpick__range"
              style={{ background: `linear-gradient(90deg, #050505, ${hslToHex(h, Math.max(s, 55), 50)}, #fafafa)` }}
              onChange={(e) => onChange(hslToHex(h, Math.max(s, 55), +e.target.value))} />
          </label>
          <label className="cpick__exact">
            <input type="color" value={stops[0]} onChange={(e) => onChange(e.target.value)} aria-label="Exact colour" />
            <span>Exact colour <code>{stops[0]}</code></span>
          </label>
        </>
      ) : (
        <>
          <div className="cpick__grads" role="radiogroup" aria-label="Gradient presets">
            {Object.entries(GRADIENTS).map(([name, g]) => (
              <button key={name} type="button" role="radio" aria-checked={value === g} title={name} className="cpick__grad"
                style={{ background: css(caseStops(g)) }} onClick={() => onChange(g)}><span>{name}</span></button>
            ))}
          </div>
          <div className="cpick__stops">
            {stops.map((x, i) => (
              <span key={i} className="cpick__stop">
                <input type="color" value={x} onChange={(e) => setStop(i, e.target.value)} aria-label={`Gradient colour ${i + 1}`} />
                {stops.length > 2 && <button type="button" className="cpick__x" aria-label={`Remove colour ${i + 1}`} onClick={() => onChange('grad:' + stops.filter((_, j) => j !== i).join('>'))}>×</button>}
              </span>
            ))}
            {stops.length < 5 && <button type="button" className="btn btn--ghost btn--sm" onClick={() => onChange('grad:' + [...stops, stops.at(-1)!].join('>'))}>Add colour</button>}
          </div>
          <p className="custom__hint">Bottom to top. Print it with a gradient spool, or change filament at layer heights (any printer with pause at height).</p>
        </>
      )}
    </div>
  )
}
