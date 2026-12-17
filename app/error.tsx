'use client'

/** Page-level fallback instead of the bare framework error screen. */
import { useEffect } from 'react'
import { isStaleChunk } from './components/SafeScene'

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    fetch('/api/client-error', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: error.message, stack: error.stack, digest: error.digest, url: window.location.href }),
    }).catch(() => {})
    // An open tab from before a deploy asks for files that no longer exist: reload once.
    if (isStaleChunk(error)) {
      try {
        if (!sessionStorage.getItem('pf-reloaded')) { sessionStorage.setItem('pf-reloaded', '1'); window.location.reload() }
      } catch { window.location.reload() }
    }
  }, [error])
  return (
    <main className="crash">
      <div>
        <h1>This page stopped</h1>
        <p>Your device and its files are safe on the server. Reloading usually fixes it; if not, open the device again from its link.</p>
        <p className="crash__code">Reported to the server{error.digest ? `, reference ${error.digest}` : ''}.</p>
        <div className="crash__actions">
          <button type="button" className="btn btn--primary" onClick={() => window.location.reload()}>Reload</button>
          <button type="button" className="btn btn--ghost" onClick={() => reset()}>Try without reloading</button>
        </div>
      </div>
    </main>
  )
}
