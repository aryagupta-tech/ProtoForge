'use client'

import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import type { Enclosure } from '@/lib/schemas'

type Profile = Enclosure['params']['profile']

/** Illustrative screen content for the assembled preview. No live sensor is connected. */
function Display({ w, h, profile }: { w: number; h: number; profile: Profile }) {
  const map = useMemo(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 512
    canvas.height = 256
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#10171c'
    ctx.fillRect(0, 0, 512, 256)
    const [value, unit] = profile === 'air' ? ['420', 'CO₂    PPM']
      : profile === 'plant' ? ['64%', 'SOIL']
      : profile === 'weather' ? ['1013', 'hPa']
      : ['ON', 'SYSTEM']
    ctx.textAlign = 'center'
    ctx.fillStyle = '#f5ffff'
    ctx.font = '600 166px system-ui'
    ctx.fillText(value, 256, 156)
    ctx.fillStyle = '#79efc2'
    ctx.font = 'bold 48px monospace'
    ctx.fillText(unit, 256, 222)
    const tex = new THREE.CanvasTexture(canvas)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.anisotropy = 4
    return tex
  }, [profile])
  useEffect(() => () => map.dispose(), [map])
  return <mesh position={[0, 0, -.22]}>
    <planeGeometry args={[w, h]}/>
    <meshBasicMaterial map={map} />
  </mesh>
}

/** Only fitted when the product is closed. Exploding reveals the actual board
 * and STL apertures, without projecting a display or lens onto the loose lid. */
export function FaceDetails({ enclosure }: { enclosure: Enclosure }) {
  const { params, cutouts, outer, trim } = enclosure
  const top = trim?.z ?? outer.h
  return <group>
    {cutouts.filter(c => c.face === 'lid').map(({ kind, center, size, for_ref }) => {
      const r = size.w / 2
      const pos: [number, number, number] = [center.x, center.y, top]
      if (kind === 'display_window') return <group key={for_ref} position={pos}>
        <Display profile={params.profile} w={size.w} h={size.h}/>
      </group>
      if (kind === 'led' || kind === 'pir') return <mesh key={for_ref} position={pos} scale={[r * .93, r * .93, r * .62]}>
        <sphereGeometry args={[1, 32, 20]}/>
        <meshPhysicalMaterial color={kind === 'pir' ? '#e8eae7' : '#7feabd'} roughness={.3}
          emissive={kind === 'pir' ? '#26231c' : '#22ba72'} clearcoat={.5}/>
      </mesh>
      if (kind === 'buzzer') return <mesh key={for_ref} position={[center.x, center.y, top - 1.3]}>
        <circleGeometry args={[r, 36]}/><meshStandardMaterial color="#101317"/>
      </mesh>
      if (kind === 'optical' || kind === 'ir') return <group key={for_ref} position={pos}>
        <mesh position={[0, 0, -.6]}>
          <boxGeometry args={[size.w * .97, size.h * .97, .95]}/>
          <meshPhysicalMaterial color="#101419" roughness={.14} clearcoat={1}/>
        </mesh>
        <mesh scale={[1, 1, .42]}>
          <sphereGeometry args={[Math.min(size.w, size.h) * .35, 32, 20]}/>
          <meshPhysicalMaterial color="#20364c" roughness={.12} metalness={.5} clearcoat={1}/>
        </mesh>
      </group>
      if (kind === 'knob' || kind === 'stick') return <group key={for_ref} position={pos}>
        <mesh rotation={[Math.PI / 2, 0, 0]} position={[0, 0, -2]}>
          <cylinderGeometry args={[r * .72, r * .72, 11, 32]}/>
          <meshStandardMaterial color="#858585" metalness={.55}/>
        </mesh>
        <mesh rotation={[Math.PI / 2, 0, 0]} position={[0, 0, 6]}>
          <cylinderGeometry args={[7.5, 8.5, 8, 56]}/>
          <meshStandardMaterial color="#1c2024" roughness={.36} metalness={.42}/>
        </mesh>
        {kind === 'knob' && <mesh position={[0, 4.5, 10]}><boxGeometry args={[.9, 5, .2]}/><meshBasicMaterial color="#ff7437"/></mesh>}
      </group>
      return null
    })}
  </group>
}
