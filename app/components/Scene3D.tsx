'use client'

/**
 * 3D view of the real board and case. Units are mm, z up (rotated into three's y-up).
 * Board mode: the PCB outline with its mounting holes; parts drop onto it one after another.
 * Case mode: the generated base and lid STLs with the board inside, pulled apart by `explode`.
 * Colours come from CSS tokens (--model-*), never literals.
 */
import { Canvas, useFrame, useLoader } from '@react-three/fiber'
import { OrbitControls } from '@react-three/drei'
import { Suspense, useMemo, useRef, useState, useEffect } from 'react'
import * as THREE from 'three'
import { STLLoader } from 'three/addons/loaders/STLLoader.js'
import type { BoardGeometry, Enclosure } from '@/lib/schemas'

function useTokens() {
  const [t, setT] = useState<Record<string, string> | null>(null)
  useEffect(() => {
    const cs = getComputedStyle(document.documentElement)
    const get = (n: string) => cs.getPropertyValue(n).trim()
    setT({
      mask: get('--model-mask'), copper: get('--model-copper'), part: get('--model-part'), chip: get('--model-chip'),
      glass: get('--model-glass'), metal: get('--model-metal'), base: get('--model-case'), lid: get('--model-lid'), bg: get('--color-paper'),
    })
  }, [])
  return t
}

/** Converts any CSS colour (including oklch) into something three understands. */
function color(css: string) {
  const c = document.createElement('canvas').getContext('2d')!
  c.fillStyle = css
  c.fillRect(0, 0, 1, 1)
  const [r, g, b] = c.getImageData(0, 0, 1, 1).data
  return new THREE.Color(r / 255, g / 255, b / 255)
}

const reduced = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

function Board({ board, z, tokens, animate }: { board: BoardGeometry; z: number; tokens: Record<string, string>; animate: boolean }) {
  const shape = useMemo(() => {
    const s = new THREE.Shape()
    s.moveTo(0, 0); s.lineTo(board.outline.width, 0); s.lineTo(board.outline.width, board.outline.height); s.lineTo(0, board.outline.height); s.closePath()
    for (const h of board.mounting_holes) {
      const p = new THREE.Path()
      p.absarc(h.center.x, h.center.y, h.diameter / 2, 0, Math.PI * 2, false)
      s.holes.push(p)
    }
    return s
  }, [board])
  const start = useRef<number | null>(null)
  const parts = useRef<(THREE.Mesh | null)[]>([])
  useFrame(({ clock }) => {
    if (start.current === null) start.current = clock.elapsedTime
    const t = clock.elapsedTime - start.current
    board.components.forEach((c, i) => {
      const m = parts.current[i]
      if (!m) return
      const k = animate ? Math.min(1, Math.max(0, (t - i * 0.07) / 0.45)) : 1
      const ease = 1 - Math.pow(1 - k, 3)
      m.position.z = board.thickness + Math.max(c.height, 0.4) / 2 + (1 - ease) * 18
      ;(m.material as THREE.MeshStandardMaterial).opacity = ease
    })
  })
  const kind = (ref: string) => board.edge_features.find((f) => f.ref === ref)?.kind
  return (
    <group position={[0, 0, z]}>
      <mesh>
        <extrudeGeometry args={[shape, { depth: board.thickness, bevelEnabled: false }]} />
        <meshStandardMaterial color={color(tokens.mask)} roughness={0.6} />
      </mesh>
      {board.mounting_holes.map((h, i) => (
        <mesh key={i} position={[h.center.x, h.center.y, board.thickness + 0.01]}>
          <ringGeometry args={[h.diameter / 2, h.diameter / 2 + 1.0, 32]} />
          <meshStandardMaterial color={color(tokens.copper)} metalness={0.6} roughness={0.35} />
        </mesh>
      ))}
      {board.components.map((c, i) => {
        const k = kind(c.ref)
        const col = k === 'display_window' ? tokens.glass : k === 'usb_c' ? tokens.metal : c.height > 1.2 ? tokens.chip : tokens.part
        return (
          <mesh key={c.ref} ref={(m) => { parts.current[i] = m }} position={[c.center.x, c.center.y, board.thickness + Math.max(c.height, 0.4) / 2]}>
            <boxGeometry args={[Math.max(0.6, c.size.w - 0.8), Math.max(0.4, c.size.h - 0.8), Math.max(c.height, 0.4)]} />
            <meshStandardMaterial color={color(col)} roughness={k === 'display_window' ? 0.2 : 0.5} metalness={k === 'usb_c' ? 0.8 : 0.05} transparent />
          </mesh>
        )
      })}
    </group>
  )
}

function Stl({ url, colorCss, z }: { url: string; colorCss: string; z: number }) {
  const geom = useLoader(STLLoader, url)
  useMemo(() => geom.computeVertexNormals(), [geom])
  return (
    <mesh geometry={geom} position={[0, 0, z]}>
      <meshStandardMaterial color={color(colorCss)} roughness={0.75} side={THREE.DoubleSide} />
    </mesh>
  )
}

function Rig({ center, span }: { center: [number, number, number]; span: number }) {
  return <OrbitControls target={center} enableDamping makeDefault minDistance={span * 0.4} maxDistance={span * 4} />
}

export interface SceneProps {
  board: BoardGeometry
  enclosure?: Enclosure | null
  mode: 'board' | 'case'
  explode?: number
  showLid?: boolean
}

export default function Scene3D({ board, enclosure, mode, explode = 0.6, showLid = true }: SceneProps) {
  const tokens = useTokens()
  const animate = !reduced()
  const inCase = mode === 'case' && enclosure
  const off = inCase ? enclosure.board_offset : { x: 0, y: 0, z: 0 }
  const outer = inCase ? enclosure.outer : { l: board.outline.width, w: board.outline.height, h: 6 }
  const span = Math.max(outer.l, outer.w)
  const center: [number, number, number] = [outer.l / 2, outer.w / 2, outer.h / 3]
  if (!tokens) return null
  return (
    <Canvas camera={{ position: [outer.l / 2 + span * 0.15, -span * 0.95, span * 0.85], up: [0, 0, 1], fov: 35, near: 1, far: 5000 }} dpr={[1, 2]}>
      <color attach="background" args={[color(tokens.bg)]} />
      <hemisphereLight args={[0xffffff, 0x222222, 1.1]} />
      <directionalLight position={[span, -span, span * 1.5]} intensity={1.6} />
      <directionalLight position={[-span, span, span]} intensity={0.5} />
      <Suspense fallback={null}>
        <group>
          {inCase && <Stl url={`/api/blobs/${enclosure.files.base_stl}`} colorCss={tokens.base} z={0} />}
          <group position={[off.x, off.y, 0]}>
            <Board board={board} z={off.z + (inCase ? explode * 14 : 0)} tokens={tokens} animate={animate && !inCase} />
          </group>
          {inCase && showLid && <Stl url={`/api/blobs/${enclosure.files.lid_stl}`} colorCss={tokens.lid} z={explode * 34} />}
        </group>
      </Suspense>
      <Rig center={center} span={span} />
    </Canvas>
  )
}
