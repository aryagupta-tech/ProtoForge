'use client'

/**
 * The 3D view, guarded. Without WebGL (hardware acceleration off, some privacy setups) or if
 * the viewer fails for any reason, the panel says so and the rest of the page keeps working.
 */
import dynamic from 'next/dynamic'
import { Component, useEffect, useState, type ReactNode } from 'react'
import type { SceneProps } from './Scene3D'

export const loadScene = () => import('./Scene3D')
const Scene3D = dynamic(loadScene, { ssr: false, loading: () => <div className="view__wait">Loading the 3D view</div> })

function webglAvailable(): boolean {
  try {
    const c = document.createElement('canvas')
    return !!(c.getContext('webgl2') || c.getContext('webgl'))
  } catch {
    return false
  }
}

/** A chunk from a previous deploy is gone: reload once to pick up the current build. */
export function isStaleChunk(e: unknown) {
  const msg = e instanceof Error ? `${e.name} ${e.message}` : String(e)
  return /ChunkLoadError|Loading chunk|Failed to fetch dynamically imported module|Importing a module script failed/i.test(msg)
}

class Boundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidCatch(error: unknown) {
    if (isStaleChunk(error) && !sessionStorageFlag()) window.location.reload()
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}

function sessionStorageFlag(): boolean {
  try {
    if (sessionStorage.getItem('pf-reloaded')) return true
    sessionStorage.setItem('pf-reloaded', '1')
  } catch { /* storage blocked: reload anyway */ }
  return false
}

function Fallback({ reason, children }: { reason: string; children?: ReactNode }) {
  return (
    <div className="view__wait view__wait--note" role="status">
      <p>{reason}</p>
      {children}
    </div>
  )
}

export function SafeScene(props: SceneProps & { files?: ReactNode }) {
  const [gl, setGl] = useState<boolean | null>(null)
  useEffect(() => setGl(webglAvailable()), [])
  if (gl === null) return <div className="view__wait">Loading the 3D view</div>
  if (!gl)
    return (
      <Fallback reason="The 3D view needs WebGL, which this browser has turned off (often hardware acceleration in the browser settings). The drawing, schematic and every file still work.">
        {props.files}
      </Fallback>
    )
  return (
    <Boundary fallback={<Fallback reason="The 3D view could not start in this browser. The drawing, schematic and every file still work.">{props.files}</Fallback>}>
      <Scene3D {...props} />
    </Boundary>
  )
}
