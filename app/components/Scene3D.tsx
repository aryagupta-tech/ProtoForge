'use client'

/**
 * 3D view of the real board and case. Units are mm, z up (rotated into three's y-up).
 * Board mode: the PCB outline with its mounting holes; parts drop onto it one after another.
 * Case mode: the generated base and lid STLs with the board inside, pulled apart by `explode`.
 * Colours come from CSS tokens (--model-*), never literals.
 * `highlight` (assembly steps) lights the named refs and fades everything else; "base", "lid"
 * and "offboard" name the case parts and the parts that sit on its floor.
 */
import { Canvas, useFrame, useLoader } from '@react-three/fiber'
import { Edges, OrbitControls } from '@react-three/drei'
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
      edge: get('--model-edge'), edgeHot: get('--color-accent'),
      cap: get('--model-keycap') || '#d9d9d6', capMod: get('--model-keycap-mod') || '#8a8d91', ink: get('--model-keycap-ink') || '#1b1c1e', rubber: get('--model-rubber') || '#26272a',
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
  return new THREE.Color().setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace)
}

/** A keycap: a rectangular frustum (wide at the skirt, narrower on top), mm. */
function keycapGeometry(w: number, d: number, h: number, inset = 2.6) {
  const g = new THREE.BufferGeometry()
  const a = [-w / 2, -d / 2, 0, w / 2, -d / 2, 0, w / 2, d / 2, 0, -w / 2, d / 2, 0]
  const t = [-w / 2 + inset, -d / 2 + inset * 0.7, h, w / 2 - inset, -d / 2 + inset * 0.7, h, w / 2 - inset, d / 2 - inset * 1.1, h, -w / 2 + inset, d / 2 - inset * 1.1, h]
  g.setAttribute('position', new THREE.Float32BufferAttribute([...a, ...t], 3))
  g.setIndex([4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7, 0, 2, 1, 0, 3, 2])
  const flat = g.toNonIndexed()
  flat.computeVertexNormals()
  return flat
}

const legendCache = new Map<string, THREE.CanvasTexture>()
function legend(text: string, ink: string) {
  const k = `${text}|${ink}`
  if (legendCache.has(k)) return legendCache.get(k)!
  const c = document.createElement('canvas')
  c.width = 128; c.height = 128
  const x = c.getContext('2d')!
  x.fillStyle = ink
  x.font = `600 ${text.length > 2 ? 30 : 52}px system-ui, sans-serif`
  x.textAlign = 'center'; x.textBaseline = 'middle'
  x.fillText(text, 64, 64)
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  legendCache.set(k, tex)
  return tex
}

/** Switch housing above the plate, its keycap and legend. Board coordinates, z from the board top. */
function KeyCap({ x, y, u, label, cap, ink, lit, edge }: { x: number; y: number; u: number; label?: string; cap: string; ink: string; lit: boolean; edge: string }) {
  const geom = useMemo(() => keycapGeometry(u * 19.05 - 1.0, 18.1, 7.6), [u])
  const op = lit ? 1 : 0.18
  return (
    <group position={[x, y, 0]}>
      <mesh position={[0, 0, 5 + 3]}>
        <boxGeometry args={[15.4, 15.4, 6]} />
        <meshStandardMaterial color={color(ink)} roughness={0.5} transparent={!lit} opacity={op} />
      </mesh>
      <mesh geometry={geom} position={[0, 0, 11.6]}>
        <meshStandardMaterial color={color(cap)} roughness={0.75} transparent={!lit} opacity={op} />
        <Edges threshold={20} color={color(edge)} />
      </mesh>
      {label && (
        <mesh position={[0, 1, 11.6 + 7.62]}>
          <planeGeometry args={[12, 12]} />
          <meshBasicMaterial map={legend(label, ink)} transparent opacity={op} depthWrite={false} />
        </mesh>
      )}
    </group>
  )
}

const reduced = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

function Board({ board, z, tokens, animate, mask, highlight }: { board: BoardGeometry; z: number; tokens: Record<string, string>; animate: boolean; mask?: string; highlight?: Set<string> }) {
  const lit = (ref: string) => !highlight || highlight.size === 0 || highlight.has(ref)
  const boardLit = !highlight || highlight.size === 0 || highlight.has('board')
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
      ;(m.material as THREE.MeshStandardMaterial).opacity = ease * (lit(c.ref) ? 1 : 0.18)
    })
  })
  const kind = (ref: string) => board.edge_features.find((f) => f.ref === ref)?.kind
  return (
    <group position={[0, 0, z]}>
      <mesh>
        <extrudeGeometry args={[shape, { depth: board.thickness, bevelEnabled: false }]} />
        <meshStandardMaterial color={color(mask ?? tokens.mask)} roughness={0.6} transparent={!boardLit} opacity={boardLit ? 1 : 0.35} />
        <Edges threshold={30} color={color(tokens.edge)} />
      </mesh>
      {board.mounting_holes.map((h, i) => (
        <mesh key={i} position={[h.center.x, h.center.y, board.thickness + 0.01]}>
          <ringGeometry args={[h.diameter / 2, h.diameter / 2 + 1.0, 32]} />
          <meshStandardMaterial color={color(tokens.copper)} metalness={0.6} roughness={0.35} />
        </mesh>
      ))}
      <group position={[0, 0, board.thickness]}>{board.edge_features.filter((f) => f.kind === 'key').map((f) => (
        <KeyCap key={`cap-${f.ref}`} x={f.center.x} y={f.center.y} u={f.key_u ?? 1} label={f.label}
          cap={(f.key_u ?? 1) !== 1 || (f.label?.length ?? 1) > 1 ? tokens.capMod : tokens.cap} ink={tokens.ink} lit={lit(f.ref)} edge={tokens.edge} />
      ))}</group>
      {board.components.map((c, i) => {
        const k = kind(c.ref)
        const on = highlight && highlight.size > 0 && highlight.has(c.ref)
        const col = on ? tokens.edgeHot : k === 'display_window' ? tokens.glass : k === 'usb_c' ? tokens.metal : c.height > 1.2 ? tokens.chip : tokens.part
        return (
          <mesh key={c.ref} ref={(m) => { parts.current[i] = m }} position={[c.center.x, c.center.y, board.thickness + Math.max(c.height, 0.4) / 2]}>
            <boxGeometry args={[Math.max(0.6, c.size.w - 0.8), Math.max(0.4, c.size.h - 0.8), Math.max(c.height, 0.4)]} />
            <meshStandardMaterial color={color(col)} roughness={k === 'display_window' ? 0.2 : 0.5} metalness={k === 'usb_c' ? 0.8 : 0.05} transparent />
            <Edges threshold={30} color={color(k || on ? tokens.edgeHot : tokens.edge)} />
          </mesh>
        )
      })}
    </group>
  )
}

function Stl({ url, colorCss, edgeCss, z, opacity = 1 }: { url: string; colorCss: string; edgeCss: string; z: number; opacity?: number }) {
  const geom = useLoader(STLLoader, url)
  useMemo(() => geom.computeVertexNormals(), [geom])
  return (
    <mesh geometry={geom} position={[0, 0, z]}>
      <meshStandardMaterial color={color(colorCss)} roughness={0.85} side={THREE.DoubleSide} transparent={opacity < 1} opacity={opacity} depthWrite={opacity === 1} />
      <Edges threshold={25} color={color(edgeCss)} />
    </mesh>
  )
}

function Battery({ o, tokens, lift, dim }: { o: NonNullable<SceneProps['enclosure']>['off_board'][number]; tokens: Record<string, string>; lift: number; dim: boolean }) {
  return (
    <mesh position={[o.x + o.l / 2, o.y + o.w / 2, o.z + o.h / 2 + lift]}>
      <boxGeometry args={[o.l, o.w, o.h]} />
      <meshStandardMaterial color={color(o.feature === 'lens_bottom' ? tokens.glass : tokens.chip)} roughness={0.6} transparent={dim} opacity={dim ? 0.2 : 1} />
      <Edges threshold={20} color={color(tokens.edgeHot)} />
    </mesh>
  )
}

type PrintedPart = NonNullable<NonNullable<SceneProps['enclosure']>['printed']>[number]
/** Printed small parts in place: the scroll wheel (rides with the board), button caps (with the lid), thumb buttons (in the base wall). */
function Printed({ p, colorCss, rubber, edge, z }: { p: PrintedPart; colorCss: string; rubber: string; edge: string; z: number }) {
  if (p.kind === 'wheel') return (
    <mesh position={[p.x, p.y, p.z + z]}>
      <cylinderGeometry args={[p.d / 2, p.d / 2, p.h, 48]} />
      <meshStandardMaterial color={color(rubber)} roughness={0.9} />
      <Edges threshold={30} color={color(edge)} />
    </mesh>
  )
  if (p.kind === 'button_cap') return (
    <mesh position={[p.x, p.y, p.z + p.h / 2 + z]} rotation={[Math.PI / 2, 0, 0]}>
      <cylinderGeometry args={[p.d / 2, p.d / 2, p.h, 32]} />
      <meshStandardMaterial color={color(colorCss)} roughness={0.7} />
      <Edges threshold={30} color={color(edge)} />
    </mesh>
  )
  return (
    <mesh position={[p.x, p.y, p.z + z]}>
      <boxGeometry args={[p.w ?? 8, p.h, p.d]} />
      <meshStandardMaterial color={color(colorCss)} roughness={0.7} />
      <Edges threshold={30} color={color(edge)} />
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
  /** User-chosen filament and solder-mask colours (data, from the customization). */
  caseColor?: string
  maskColor?: string
  /** Refs to light up (assembly steps); empty or absent lights everything. */
  highlight?: string[]
}

export default function Scene3D({ board, enclosure, mode, explode = 0.6, showLid = true, caseColor, maskColor, highlight }: SceneProps) {
  const hl = useMemo(() => new Set(highlight ?? []), [highlight])
  const focus = hl.size > 0
  const dimCase = (part: string) => focus && !hl.has(part)
  const tokens = useTokens()
  const animate = !reduced()
  const inCase = mode === 'case' && enclosure
  const off = inCase ? enclosure.board_offset : { x: 0, y: 0, z: 0 }
  const outer = inCase ? enclosure.outer : { l: board.outline.width, w: board.outline.height, h: 6 }
  const span = Math.max(outer.l, outer.w)
  const center: [number, number, number] = [outer.l / 2, outer.w / 2, outer.h / 3]
  if (!tokens) return null
  return (
    <Canvas camera={{ position: [outer.l / 2 + span * 0.18, -span * 1.1, span * 0.95], up: [0, 0, 1], fov: 35, near: 1, far: 5000 }} dpr={[1, 2]} gl={{ alpha: true, antialias: true }}>
      <hemisphereLight args={[0xffffff, 0x222222, 1.5]} />
      <directionalLight position={[span, -span, span * 1.5]} intensity={2.2} />
      <directionalLight position={[-span, span, span]} intensity={0.5} />
      <Suspense fallback={null}>
        <group>
          {inCase && <Stl url={`/api/blobs/${enclosure.files.base_stl}`} colorCss={caseColor ?? tokens.base} edgeCss={hl.has('base') ? tokens.edgeHot : tokens.edge} z={0} opacity={dimCase('base') ? 0.25 : 1} />}
          {inCase && enclosure.off_board?.map((o) => <Battery key={o.ref} o={o} tokens={tokens} lift={explode * 5} dim={focus && !hl.has('offboard') && !hl.has(o.ref)} />)}
          <group position={[off.x, off.y, 0]}>
            <Board board={board} z={off.z + (inCase ? explode * 14 : 0)} tokens={tokens} animate={animate && !inCase} mask={maskColor} highlight={hl} />
          </group>
          {inCase && enclosure.printed?.filter((p) => showLid || p.kind !== 'button_cap').map((p) => (
            <Printed key={`${p.kind}-${p.ref}`} p={p} colorCss={caseColor ?? tokens.lid} rubber={tokens.rubber} edge={tokens.edge}
              z={p.kind === 'wheel' ? explode * 14 : p.kind === 'button_cap' ? explode * 34 : 0} />
          ))}
          {inCase && showLid && <Stl url={`/api/blobs/${enclosure.files.lid_stl}`} colorCss={caseColor ?? tokens.lid} edgeCss={hl.has('lid') ? tokens.edgeHot : tokens.edge} z={explode * 34} opacity={dimCase('lid') ? 0.2 : 1} />}
        </group>
      </Suspense>
      <Rig center={center} span={span} />
    </Canvas>
  )
}
