'use client'

/** Change the design in plain words. The model edits the spec; everything affected rebuilds. */
import { useState, type FormEvent } from 'react'

export interface EditEntry { message: string; changes: string[]; diff: string[]; at: number }

const SUGGEST: Record<string, string[]> = {
  keypad: ['Make it wireless', 'Make it a 40% ortholinear', 'Add a volume knob', 'Make the case white', 'Remove the RGB'],
  mouse: ['Make it wireless', 'Add RGB lighting', 'Add a DPI button', 'Make the shell white', 'Use 3 buttons'],
  default: ['Add another button', 'Make it battery powered', 'Add a buzzer', 'Make the case blue', 'Add Bluetooth'],
}

export function ChatEdit({ projectId, edits, busy, onDone, form }: { projectId: string; edits: EditEntry[]; busy: boolean; onDone: (e: EditEntry) => void; form?: string }) {
  const suggest = SUGGEST[form ?? ''] ?? SUGGEST.default
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function send(message: string) {
    if (message.trim().length < 3) { setError('Say what to change, for example "add a second button".'); return }
    setSending(true)
    setError(null)
    try {
      const res = await fetch(`/api/projects/${projectId}/edit`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message }) })
      const body = await res.json()
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`)
      onDone({ message, changes: body.changes ?? [], diff: body.diff ?? [], at: Date.now() })
      setText('')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setSending(false)
    }
  }
  const onSubmit = (e: FormEvent) => { e.preventDefault(); void send(text) }
  const disabled = busy || sending
  return (
    <section className="chat" aria-labelledby="chat-h">
      <h2 id="chat-h" className="chat__title">Edit requirements</h2>
      {edits.length > 0 && (
        <ol className="chat__log">
          {edits.map((e) => (
            <li key={e.at}>
              <p className="chat__you">{e.message}</p>
              <p className="chat__done">{e.changes.join(' ')}</p>
              {e.diff.length > 0 && <p className="chat__diff">{e.diff.map((d) => <span key={d} className="tag" data-kind={d.startsWith('+') ? 'add' : d.startsWith('-') ? 'remove' : 'change'}>{d}</span>)}</p>}
            </li>
          ))}
        </ol>
      )}
      <form className="chat__form" onSubmit={onSubmit} noValidate>
        <label htmlFor="chat-in" className="visually-hidden">Describe a change</label>
        <input id="chat-in" name="change" className="input" value={text} onChange={(e) => { setText(e.target.value); setError(null) }}
          placeholder="Add a second button, make it wireless..." autoComplete="off" disabled={disabled} aria-describedby={error ? 'chat-err' : undefined} />
        <button type="submit" className="btn btn--primary btn--sm" disabled={disabled} aria-busy={sending}>{sending ? 'Editing' : 'Apply'}</button>
      </form>
      {!edits.length && (
        <ul className="chips chips--small" aria-label="Example changes">
          {suggest.map((s) => <li key={s}><button type="button" className="chip" disabled={disabled} onClick={() => void send(s)}>{s}</button></li>)}
        </ul>
      )}
      {error && <p id="chat-err" className="help help--error" role="alert">{error}</p>}
    </section>
  )
}
