'use client'

/**
 * 3D view of the real board and case. Units are mm, z up (rotated into three's y-up).
 * Board mode: the PCB outline with its mounting holes; parts drop onto it one after another.
 * Case mode: the generated base and lid STLs with the board inside, pulled apart by `explode`.
 * `highlight` (assembly steps) lights the named refs and fades everything else; "base", "lid"
 * and "offboard" name the case parts and the parts that sit on its floor.
 */
import { FaceDetails } from './FaceDetails'
import { Canvas, useFrame, useLoader, useThree } from '@react-three/fiber'
import { ContactShadows, Edges, OrbitControls } from '@react-three/drei'
import { Suspense, useLayoutEffect, useMemo, useRef, useState, useEffect } from 'react'
import * as THREE from 'three'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import { STLLoader } from 'three/addons/loaders/STLLoader.js'
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js'
import { caseStops, type BoardGeometry, type Copper, type Enclosure } from '@/lib/schemas'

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

/** Routed copper of one layer as one flat mesh (board coordinates, mm, at height z). */
function copperGeometry(cu: Copper, layer: 0 | 1, z: number) {
  const v: number[] = []
  const quad = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number) => v.push(ax, ay, z, bx, by, z, cx, cy, z, ax, ay, z, cx, cy, z, dx, dy, z)
  const disc = (x: number, y: number, r: number) => {
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2, b = ((k + 1) / 8) * Math.PI * 2
      v.push(x, y, z, x + r * Math.cos(a), y + r * Math.sin(a), z, x + r * Math.cos(b), y + r * Math.sin(b), z)
    }
  }
  for (const t of cu.tracks) {
    if (t.l !== layer) continue
    const hw = t.w / 2
    for (let i = 0; i + 3 < t.p.length; i += 2) {
      const x0 = t.p[i], y0 = t.p[i + 1], x1 = t.p[i + 2], y1 = t.p[i + 3]
      const len = Math.hypot(x1 - x0, y1 - y0) || 1
      const nx = (-(y1 - y0) / len) * hw, ny = ((x1 - x0) / len) * hw
      quad(x0 + nx, y0 + ny, x0 - nx, y0 - ny, x1 - nx, y1 - ny, x1 + nx, y1 + ny)
      disc(x1, y1, hw) // round joints
    }
  }
  for (const [x, y, w, h, l] of cu.pads) if (l === layer) quad(x - w / 2, y - h / 2, x + w / 2, y - h / 2, x + w / 2, y + h / 2, x - w / 2, y + h / 2)
  for (const [x, y, d] of cu.vias) disc(x, y, d / 2)
  for (const [x, y, od] of cu.holes) disc(x, y, od / 2)
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3))
  g.computeVertexNormals()
  return g
}

function CopperLayer({ cu, thickness, tokens }: { cu: Copper; thickness: number; tokens: Record<string, string> }) {
  const top = useMemo(() => copperGeometry(cu, 0, thickness + 0.03), [cu, thickness])
  const bottom = useMemo(() => copperGeometry(cu, 1, -0.03), [cu])
  return (
    <group>
      <mesh geometry={top}><meshStandardMaterial color={color(tokens.copper)} metalness={0.55} roughness={0.38} side={THREE.DoubleSide} polygonOffset polygonOffsetFactor={-2} /></mesh>
      <mesh geometry={bottom}><meshStandardMaterial color={color(tokens.copper)} metalness={0.55} roughness={0.38} side={THREE.DoubleSide} polygonOffset polygonOffsetFactor={-2} /></mesh>
    </group>
  )
}

const reduced = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

function Board({ board, z, tokens, animate, mask, highlight, copper, onPick }: { board: BoardGeometry; z: number; tokens: Record<string, string>; animate: boolean; mask?: string; highlight?: Set<string>; copper?: Copper | null; onPick?: (ref: string) => void }) {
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
      {copper && <CopperLayer cu={copper} thickness={board.thickness} tokens={tokens} />}
      {board.mounting_holes.map((h, i) => (
        <mesh key={i} position={[h.center.x, h.center.y, board.thickness + 0.01]}>
          <ringGeometry args={[h.diameter / 2, h.diameter / 2 + 1.0, 32]} />
          <meshStandardMaterial color={color(tokens.copper)} metalness={0.6} roughness={0.35} />
        </mesh>
      ))}
      <group position={[0, 0, board.thickness]}>{board.edge_features.filter((f) => f.kind === 'key').map((f) => (
        <KeyCap key={`cap-${f.ref}`} x={f.center.x} y={f.center.y} u={f.key_u ?? 1} label={f.label}
          cap={f.label === '1' ? '#ff6938' : (f.key_u ?? 1) !== 1 || (f.label?.length ?? 1) > 1 ? tokens.capMod : tokens.cap} ink={tokens.ink} lit={lit(f.ref)} edge={tokens.edge} />
      ))}</group>
      {board.components.map((c, i) => {
        const k = kind(c.ref)
        const on = highlight && highlight.size > 0 && highlight.has(c.ref)
        const col = on ? tokens.edgeHot : k === 'display_window' ? tokens.glass : k === 'usb_c' ? tokens.metal : c.height > 1.2 ? tokens.chip : tokens.part
        return (
          <mesh key={c.ref} ref={(m) => { parts.current[i] = m }} position={[c.center.x, c.center.y, board.thickness + Math.max(c.height, 0.4) / 2]}
            onClick={onPick ? (e) => { e.stopPropagation(); onPick(c.ref) } : undefined}
            onPointerOver={onPick ? () => { document.body.style.cursor = 'pointer' } : undefined}
            onPointerOut={onPick ? () => { document.body.style.cursor = '' } : undefined}>
            <boxGeometry args={[Math.max(0.6, c.size.w - 0.8), Math.max(0.4, c.size.h - 0.8), Math.max(c.height, 0.4)]} />
            <meshStandardMaterial color={color(col)} roughness={k === 'display_window' ? 0.2 : 0.5} metalness={k === 'usb_c' ? 0.8 : 0.05} transparent />
            <Edges threshold={30} color={color(k || on ? tokens.edgeHot : tokens.edge)} />
          </mesh>
        )
      })}
    </group>
  )
}

const FINISH: Record<string, { roughness: number; metalness: number; clearcoat: number }> = {
  matte: { roughness: 0.85, metalness: 0, clearcoat: 0 },
  silk: { roughness: 0.32, metalness: 0.42, clearcoat: 0.2 },
  gloss: { roughness: 0.18, metalness: 0.04, clearcoat: 1 },
}

/** A case part. One stop: a solid colour; more: a gradient from the floor (z = 0) to the top (z = zTop). */
function Stl({ url, colorCss, stops, zTop = 1, finish = 'matte', edgeCss, z, opacity = 1, glow = false }: { url: string; glow?: boolean; colorCss: string; stops?: string[]; zTop?: number; finish?: string; edgeCss: string; z: number; opacity?: number }) {
  const raw = useLoader(STLLoader, url)
  const grad = stops && stops.length > 1
  const geom = useMemo(() => {
    // Smooth shading across curved shells, crisp at real edges (over 40 degrees).
    const g = toCreasedNormals(raw.clone(), (40 * Math.PI) / 180)
    if (grad) {
      const cols = stops!.map((s) => new THREE.Color(s))
      const pos = g.getAttribute('position')
      const out = new Float32Array(pos.count * 3)
      const tmp = new THREE.Color()
      for (let i = 0; i < pos.count; i++) {
        const t = Math.min(1, Math.max(0, pos.getZ(i) / zTop)) * (cols.length - 1)
        const k = Math.min(cols.length - 2, Math.floor(t))
        tmp.copy(cols[k]).lerp(cols[k + 1], t - k)
        out[i * 3] = tmp.r; out[i * 3 + 1] = tmp.g; out[i * 3 + 2] = tmp.b
      }
      g.setAttribute('color', new THREE.BufferAttribute(out, 3))
    }
    return g
  }, [raw, grad, stops?.join(), zTop])
  const f = FINISH[finish] ?? FINISH.matte
  return (
    <mesh geometry={geom} position={[0, 0, z]}>
      {/* Switching vertex colours changes the shader. Recreate it on solid/gradient transitions. */}
      <meshPhysicalMaterial key={grad ? 'gradient' : 'solid'} color={grad ? '#ffffff' : color(colorCss)} vertexColors={!!grad} roughness={f.roughness} metalness={f.metalness} clearcoat={f.clearcoat} clearcoatRoughness={0.2}
        emissive={glow ? '#ffb33d' : '#000000'} emissiveIntensity={glow ? .35 : 0} side={THREE.DoubleSide} transparent={opacity < 1} opacity={opacity} depthWrite={opacity === 1} />
      <Edges threshold={25} color={color(edgeCss)} transparent opacity={glow ? .025 : .12} />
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

/** Fit an oblique orthographic view, including the lifted lid, on small screens.
 * Orbit and manual zoom are left alone until the viewport or assembly size changes. */
function Rig({ center, width, depth, height }: { center: [number, number, number]; width: number; depth: number; height: number }) {
  const { camera, size, gl, scene } = useThree()
  const zoom = 0.79 * Math.min(size.width / (width * .95 + depth * .32), size.height / ((depth * .95 + width * .32) * .62 + height * .79))
  useLayoutEffect(() => {
    camera.zoom = zoom
    camera.updateProjectionMatrix()
  }, [camera, zoom])
  useEffect(() => {
    const studio = new RoomEnvironment()
    const generator = new THREE.PMREMGenerator(gl)
    const texture = generator.fromScene(studio, 0.04)
    scene.environment = texture.texture
    scene.environmentIntensity = 0.55
    generator.dispose()
    studio.dispose()
    return () => { scene.environment = null; texture.dispose() }
  }, [gl, scene])
  return <OrbitControls target={center} enableDamping makeDefault minZoom={zoom * .35} maxZoom={zoom * 5} />
}

export interface SceneProps {
  board: BoardGeometry
  enclosure?: Enclosure | null
  mode: 'board' | 'case'
  explode?: number
  showLid?: boolean
  /** User-chosen filament and solder-mask colours (data, from the customization). */
  powered?: boolean
  caseColor?: string
  /** matte, silk or gloss */
  finish?: string
  maskColor?: string
  /** Routed copper to draw on the board. */
  copper?: Copper | null
  /** Called with a part's ref when it is clicked. */
  onPick?: (ref: string) => void
  /** Refs to light up (assembly steps); empty or absent lights everything. */
  highlight?: string[]
}

export default function Scene3D({ board, enclosure, mode, explode = 0.6, showLid = true, powered = true, caseColor, finish, maskColor, highlight, copper, onPick }: SceneProps) {
  const stops = caseColor ? caseStops(caseColor) : null
  const topCss = stops ? stops[stops.length - 1] : undefined
  const hl = useMemo(() => new Set(highlight ?? []), [highlight])
  const focus = hl.size > 0
  const dimCase = (part: string) => focus && !hl.has(part)
  const tokens = useTokens()
  const animate = !reduced()
  const inCase = mode === 'case' && enclosure
  const diffuser = inCase && enclosure.params.profile === 'lamp' && enclosure.params.shape === 'puck'
  const off = inCase ? enclosure.board_offset : { x: 0, y: 0, z: 0 }
  const outer = inCase ? enclosure.outer : { l: board.outline.width, w: board.outline.height, h: 6 }
  const span = Math.max(outer.l, outer.w)
  const center: [number, number, number] = [outer.l / 2 + (inCase ? enclosure.origin_x ?? 0 : 0), outer.w / 2, outer.h / 2]
  const lift = inCase ? explode * (showLid ? 34 : 14) : 0
  const faceForward = inCase && ['air', 'weather', 'instrument', 'range'].includes(enclosure.params.profile ?? '')
  const height = Math.max(outer.h, board.layout === 'keyboard' ? 24 : 12) + lift
  if (!tokens) return null
  return (
    <Canvas orthographic camera={{ position: [center[0] + span * .64, center[1] - span * 1.9, center[2] + span * (faceForward ? 2.85 : diffuser ? 1.16 : 1.58)], up: [0, 0, 1], near: 1, far: 5000 }} dpr={[1, 2]} gl={{ alpha: true, antialias: true }}>
      <hemisphereLight args={[0xffffff, 0x393329, 1.12]} />
      <directionalLight position={[-span, -span, span * 1.5]} intensity={2} />
      <directionalLight position={[span * .8, span * .6, span * .35]} intensity={1.25} />
      <directionalLight position={[-span, span, span]} intensity={0.5} />
      <Suspense fallback={null}>
        <group position={[0, 0, -lift / 2]}>
          {inCase && <group position={[center[0], center[1], -.35]} rotation={[Math.PI / 2, 0, 0]}>
            <ContactShadows frames={4} scale={span * 1.55} opacity={.42} blur={3} far={span * .4} resolution={384} color="#28211b"/>
          </group>}
          {inCase && <Stl url={`/api/blobs/${enclosure.files.base_stl}`} colorCss={stops?.[0] ?? tokens.base} stops={stops ?? undefined} zTop={enclosure.outer.h} finish={finish} edgeCss={hl.has('base') ? tokens.edgeHot : tokens.edge} z={0} opacity={dimCase('base') ? 0.25 : 1} />}
          {inCase && enclosure.off_board?.map((o) => <Battery key={o.ref} o={o} tokens={tokens} lift={explode * 5} dim={focus && !hl.has('offboard') && !hl.has(o.ref)} />)}
          <group position={[off.x, off.y, 0]}>
            <Board board={board} z={off.z + (inCase ? explode * 14 : 0)} tokens={tokens} animate={animate && !inCase} mask={maskColor} highlight={hl} copper={copper} onPick={onPick} />
          </group>
          {inCase && enclosure.printed?.filter((p) => showLid || p.kind !== 'button_cap').map((p) => (
            <Printed key={`${p.kind}-${p.ref}`} p={p} colorCss={p.kind === 'button_cap' && inCase && enclosure.params.profile ? '#ff652c' : topCss ?? tokens.lid} rubber={tokens.rubber} edge={tokens.edge}
              z={p.kind === 'wheel' ? explode * 14 : p.kind === 'button_cap' ? explode * 34 : 0} />
          ))}
          {inCase && showLid && <Stl url={`/api/blobs/${enclosure.files.lid_stl}`} colorCss={diffuser ? (powered ? '#ffb649' : '#e7e3d9') : topCss ?? tokens.lid} glow={!!diffuser && powered} stops={diffuser ? undefined : stops ?? undefined} zTop={enclosure.outer.h} finish={finish} edgeCss={hl.has('lid') ? tokens.edgeHot : tokens.edge} z={explode * 34} opacity={dimCase('lid') ? 0.2 : 1} />}
          {inCase && showLid && enclosure.files.trim_stl && enclosure.trim && <Stl
            url={`/api/blobs/${enclosure.files.trim_stl}`} colorCss={enclosure.trim.color} finish={enclosure.params.profile === 'range' ? 'silk' : 'matte'}
            edgeCss={tokens.edge} z={enclosure.trim.z + explode * 41} opacity={dimCase('lid') ? .2 : 1}/>}
          {inCase && showLid && !focus && explode === 0 && enclosure.params.profile && <FaceDetails enclosure={enclosure}/>}
        </group>
      </Suspense>
      <Rig center={center} width={outer.l} depth={outer.w} height={height} />
    </Canvas>
  )
}
