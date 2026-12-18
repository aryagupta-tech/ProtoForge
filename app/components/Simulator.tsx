'use client'

/**
 * Live preview: runs this design's firmware logic in the browser. Inputs (sensor readings,
 * buttons, knobs, the mouse sensor) are simulated; the alarm rules, thresholds, screen text,
 * outputs and serial lines follow the generated firmware (same rules, same formats).
 */
import { useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react'
import type { Firmware, Spec } from '@/lib/schemas'

type Sim = NonNullable<Firmware['sim']>
type Val = number | boolean

const RANGES: Record<string, [number, number, number]> = {
  temperatureC: [-10, 50, 22], humidityRH: [0, 100, 45], co2ppm: [400, 5000, 650], pressureHPa: [950, 1050, 1013], lightLux: [0, 2000, 300],
  distanceMM: [20, 2000, 800], accelG: [0, 4, 1], soilPercent: [0, 100, 55], heartBPM: [40, 200, 72], soundLevel: [0, 4095, 300],
  weightG: [0, 5000, 0], speedKmh: [0, 120, 0], stickX: [0, 4095, 2048], stickY: [0, 4095, 2048], latitude: [-90, 90, 12.97], longitude: [-180, 180, 77.59],
  irCode: [0, 255, 0], cardId: [0, 99999, 0],
}
const range = (name: string): [number, number, number] => RANGES[name] ?? (/Pos$/.test(name) ? [-50, 50, 0] : [0, 100, 0])

function fmt(r: Sim['readings'][number], v: Val | undefined) {
  if (r.type === 'bool') return v ? 'yes' : 'no'
  const n = typeof v === 'number' ? v : 0
  return r.type === 'int' ? String(Math.round(n)) : n.toFixed(r.name === 'latitude' || r.name === 'longitude' ? 5 : 1)
}

const BUTTON_NAME = (hid: Sim['hid'], sig: string, i: number, label?: string | null) =>
  hid === 'mouse' ? ['Left click', 'Right click', 'Middle click', 'Back', 'Forward'][i] ?? `Button ${i + 1}`
  : /KNOB.*_SW$/.test(sig) ? 'Knob press' : label ? label : hid === 'keyboard' ? `Key ${i + 1}` : `Button ${i + 1}`

/** What a key with this legend types into the preview. */
function typeKey(t: string, label: string) {
  if (label.length === 1) return t + label.toLowerCase()
  if (/^space$/i.test(label)) return t + ' '
  if (/^(backspace|bksp)$/i.test(label)) return t.slice(0, -1)
  if (/^enter$/i.test(label)) return t + '⏎'
  return t + `‹${label}›`
}

export function Simulator({ fw, spec }: { fw: Firmware; spec: Spec }) {
  const sim = fw.sim!
  const [vals, setVals] = useState<Record<string, Val>>(() => Object.fromEntries(sim.readings.map((r) => [r.name, r.type === 'bool' ? false : range(r.name)[2]])))
  const [log, setLog] = useState<string[]>([`${spec.name} ready`])
  const [pressed, setPressed] = useState<number | null>(null)
  const [typed, setTyped] = useState('')
  const [cursor, setCursor] = useState({ x: 50, y: 50 })
  const [hidLog, setHidLog] = useState<string[]>([])
  const [irSent, setIrSent] = useState<string | null>(null)
  const drag = useRef<{ x: number; y: number } | null>(null)
  const cpi = spec.parameters.find((p) => /dpi|cpi/i.test(p.key))?.value ?? 1600

  const alarm = useMemo(() => {
    const conds = sim.rules.map((r) => { const v = Number(vals[r.reading] ?? 0); return r.op === '<' ? v < r.value : v > r.value })
    if (sim.motion_gated) return !!vals.motionDetected && conds.every(Boolean)
    return conds.some(Boolean)
  }, [sim, vals])

  // The serial line, printed on the firmware's sample interval (capped at 1 s here).
  const shown = sim.readings.filter((r) => !/^(moveX|moveY)$/.test(r.name)).slice(0, 8)
  const latest = useRef({ vals, alarm })
  latest.current = { vals, alarm }
  useEffect(() => {
    if (sim.hid && !shown.length) return
    const t = window.setInterval(() => {
      const { vals: v, alarm: a } = latest.current
      const line = shown.length ? `${shown.map((r) => `${r.label}=${fmt(r, v[r.name])}${r.unit}`).join(' ')} alarm=${a ? 1 : 0}` : `alarm=${a ? 1 : 0}`
      setLog((l) => [...l.slice(-7), line])
    }, Math.max(400, Math.min(sim.interval_ms, 1000)))
    return () => window.clearInterval(t)
  }, [sim.interval_ms, sim.hid, shown.length]) // eslint-disable-line react-hooks/exhaustive-deps

  const has = (o: string) => sim.outputs.includes(o)
  const report = (s: string) => setHidLog((l) => [...l.slice(-5), s])
  const press = (i: number, sig: string) => {
    setPressed(i)
    window.setTimeout(() => setPressed(null), 160)
    if (sim.hid === 'mouse') report(`press ${BUTTON_NAME('mouse', sig, i).toLowerCase()}`)
    else if (sim.hid === 'keyboard') {
      const k = sim.labels?.[i] ?? '123456789abcdefghijklmnopqrstuvwxyz'[i % 35]
      setTyped((t) => typeKey(t, k).slice(-32)); report(`key ${k.length === 1 ? `'${k.toLowerCase()}'` : k}`)
    }
    else if (sim.hid === 'gamepad') report(`button ${i + 1}`)
    else {
      setLog((l) => [...l.slice(-7), `button ${i + 1} pressed`])
      if (has('irTx')) { const code = `0x${(0x08 + i * 2).toString(16).padStart(2, '0').toUpperCase()}`; setIrSent(code); setLog((l) => [...l.slice(-7), `sent IR command ${code}`]) }
    }
  }
  const turn = (enc: string, d: number) => {
    const key = `${enc.toLowerCase()}Pos`
    if (sim.hid === 'mouse') report(`wheel ${d > 0 ? '+1' : '-1'}`)
    else if (sim.hid === 'keyboard') { setTyped((t) => (t + (d > 0 ? '↑' : '↓')).slice(-24)); report(d > 0 ? 'up arrow' : 'down arrow') }
    else setVals((v) => ({ ...v, [key]: Number(v[key] ?? 0) + d }))
  }
  const onPad = (e: RPointerEvent<HTMLDivElement>) => {
    if (!drag.current) return
    const dx = e.clientX - drag.current.x, dy = e.clientY - drag.current.y
    drag.current = { x: e.clientX, y: e.clientY }
    // A pixel of pad travel is about 0.25 mm of desk; the sensor reports counts at the set CPI.
    const cx = Math.round((dx * 0.25 / 25.4) * cpi), cy = Math.round((dy * 0.25 / 25.4) * cpi)
    if (!cx && !cy) return
    setCursor((c) => ({ x: Math.max(2, Math.min(98, c.x + cx / 40)), y: Math.max(2, Math.min(98, c.y + cy / 40)) }))
    report(`move dx=${Math.max(-127, Math.min(127, cx))} dy=${Math.max(-127, Math.min(127, cy))}`)
  }

  const screenLines = sim.display ? [
    ...(sim.display === 'tft' ? [spec.name.slice(0, 14)] : []),
    ...(shown.length ? shown.slice(0, 5).map((r) => `${r.label} ${fmt(r, vals[r.name])} ${r.unit}`) : [spec.name.slice(0, 20)]),
    ...(alarm && (sim.rules.length || sim.motion_gated) ? ['ALERT'] : []),
  ] : []

  return (
    <div className="view sim">
      <div className="sim__grid">
        <section className="sim__inputs" aria-labelledby="sim-in">
          <h2 id="sim-in" className="sim__h">Inputs</h2>
          {sim.readings.filter((r) => !/^(moveX|moveY|stickX|stickY|irCode|cardId)$/.test(r.name) && !/Pos$/.test(r.name)).map((r) => {
            const [lo, hi] = range(r.name)
            const rule = sim.rules.find((x) => x.reading === r.name)
            return r.type === 'bool' ? (
              <label key={r.name} className="sim__row sim__row--bool">
                <input type="checkbox" checked={!!vals[r.name]} onChange={(e) => setVals({ ...vals, [r.name]: e.target.checked })} />
                <span>{r.label}</span>
              </label>
            ) : (
              <label key={r.name} className="sim__row">
                <span className="sim__label">{r.label}<span className="num">{fmt(r, vals[r.name])} {r.unit}</span></span>
                <input type="range" min={lo} max={hi} step={r.type === 'int' ? 1 : (hi - lo) / 200} value={Number(vals[r.name] ?? lo)} onChange={(e) => setVals({ ...vals, [r.name]: Number(e.target.value) })} />
                {rule && <span className="sim__rule">alarm when {rule.op === '<' ? 'below' : 'above'} <span className="num">{rule.value} {r.unit}</span></span>}
              </label>
            )
          })}
          {sim.hid === 'mouse' && (
            <div className="sim__pad" onPointerDown={(e) => { drag.current = { x: e.clientX, y: e.clientY }; e.currentTarget.setPointerCapture(e.pointerId) }}
              onPointerMove={onPad} onPointerUp={() => { drag.current = null }} onWheel={(e) => turn('WHEEL', e.deltaY < 0 ? 1 : -1)}
              role="application" aria-label="Desk: drag to move the mouse, scroll for the wheel">
              <span>Drag here to move the mouse · scroll for the wheel</span>
            </div>
          )}
          {(sim.hid === 'gamepad' || sim.readings.some((r) => r.name === 'stickX')) && (
            <div className="sim__stick">
              {(['stickX', 'stickY'] as const).map((k) => (
                <label key={k} className="sim__row"><span className="sim__label">Stick {k.slice(-1)}<span className="num">{Math.round(Number(vals[k] ?? 2048))}</span></span>
                  <input type="range" min={0} max={4095} value={Number(vals[k] ?? 2048)} onChange={(e) => { setVals({ ...vals, [k]: Number(e.target.value) }); if (sim.hid === 'gamepad') report(`${k === 'stickX' ? 'x' : 'y'}=${Math.round((Number(e.target.value) / 4095) * 254 - 127)}`) }} /></label>
              ))}
            </div>
          )}
          {(sim.buttons.length > 0 || sim.encoders.length > 0) && (
            <div className="sim__buttons">
              {sim.buttons.map((b, i) => (
                <button key={b} type="button" className="sim__btn" aria-pressed={pressed === i} onClick={() => press(i, b)}>{BUTTON_NAME(sim.hid, b, i, sim.labels?.[i])}</button>
              ))}
              {sim.encoders.map((e) => (
                <span key={e} className="sim__enc">
                  <button type="button" className="sim__btn" onClick={() => turn(e, -1)} aria-label={`Turn ${e.toLowerCase()} down`}>−</button>
                  <span className="sim__enc-label">{e.startsWith('WHEEL') ? 'Wheel' : 'Knob'}{sim.hid ? '' : <> <span className="num">{Number(vals[`${e.toLowerCase()}Pos`] ?? 0)}</span></>}</span>
                  <button type="button" className="sim__btn" onClick={() => turn(e, 1)} aria-label={`Turn ${e.toLowerCase()} up`}>+</button>
                </span>
              ))}
            </div>
          )}
        </section>

        <section className="sim__device" aria-labelledby="sim-out">
          <h2 id="sim-out" className="sim__h">The device</h2>
          {sim.display && (
            <div className={`sim__screen sim__screen--${sim.display}`} data-alarm={alarm || undefined} aria-label="Screen">
              {screenLines.map((l, i) => <div key={i}>{l}</div>)}
            </div>
          )}
          {sim.hid === 'mouse' && (
            <div className="sim__desktop" aria-label="Computer screen"><span className="sim__cursor" style={{ left: `${cursor.x}%`, top: `${cursor.y}%` }} /></div>
          )}
          {sim.hid === 'keyboard' && <div className="sim__typed" aria-label="Typed text">{typed || <span className="dim">Press a key</span>}<span className="sim__caret" /></div>}
          <ul className="sim__outs">
            {(has('led') || has('buzzer') || has('speaker') || has('relay') || has('servo') || has('strip') || has('vibrate') || has('motor') || has('irTx') || has('sd')) ? null : !sim.hid && <li className="dim">No outputs besides the serial log</li>}
            {has('led') && <li><span className="sim__led" data-on={alarm || undefined} />Status LED {alarm ? 'on' : 'off'}</li>}
            {has('buzzer') && <li><span className="sim__beep" data-on={alarm || undefined} />Buzzer {alarm ? 'beeping every 2 s' : 'quiet'}</li>}
            {has('speaker') && <li><span className="sim__beep" data-on={alarm || undefined} />Speaker {alarm ? 'chiming' : 'quiet'}</li>}
            {has('relay') && <li><span className="sim__led" data-on={alarm || undefined} />Relay {alarm ? 'closed: load on' : 'open: load off'}</li>}
            {has('servo') && <li><span className="sim__servo" style={{ transform: `rotate(${alarm ? 90 : 0}deg)` }} />Servo at {alarm ? 90 : 0}°</li>}
            {has('vibrate') && <li><span className="sim__beep" data-on={alarm || pressed !== null || undefined} />Vibration {alarm || pressed !== null ? 'buzzing' : 'off'}</li>}
            {has('motor') && <li><span className="sim__led" data-on={alarm || Number(vals.stickY ?? 2048) > 2300 || Number(vals.stickY ?? 2048) < 1800 || undefined} />Motors {sim.readings.some((r) => r.name === 'stickX') ? 'follow the stick' : alarm ? 'driving' : 'stopped'}</li>}
            {has('strip') && <li><span className="sim__strip" data-alarm={alarm || undefined} />RGB LEDs {sim.hid ? 'cycling colours' : alarm ? 'red' : 'dim green'}</li>}
            {has('irTx') && <li><span className="sim__led" data-on={irSent ? true : undefined} />IR {irSent ? `sent ${irSent}` : 'idle: press a button'}</li>}
            {has('sd') && <li><span className="sim__led" data-on />Logging to microSD: log.csv</li>}
          </ul>
          <div className="sim__serial" aria-label={sim.hid ? 'Reports sent to the computer' : 'Serial monitor'}>
            <p className="sim__serial-h">{sim.hid ? `${sim.hid_transport === 'ble' ? 'Bluetooth' : 'USB'} ${sim.hid} reports` : 'Serial monitor, 115200 baud'}</p>
            {(sim.hid ? hidLog : log).map((l, i) => <code key={i}>{l}</code>)}
            {sim.hid && !hidLog.length && <code className="dim">Use the inputs to send reports</code>}
          </div>
        </section>
      </div>
      <p className="view__caption"><span className="dim">Runs the same rules as the generated firmware</span>{sim.rules.length ? `: alarm when ${sim.rules.map((r) => `${sim.readings.find((x) => x.name === r.reading)?.label ?? r.reading} ${r.op === '<' ? 'below' : 'above'} ${r.value}`).join(sim.motion_gated ? ' and ' : ' or ')}${sim.motion_gated ? ', while motion is seen' : ''}.` : '.'}</p>
    </div>
  )
}
