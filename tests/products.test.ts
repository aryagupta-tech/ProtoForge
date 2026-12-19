import { afterEach, describe, expect, it, vi } from 'vitest'
import { GOLDEN_PROMPTS } from '@/app/golden'
import { caseDefaults, resolvedCustom } from '@/lib/enclosure/profile'
import { generateEnclosure, DEFAULT_PARAMS } from '@/lib/enclosure/generate'
import { keyLayout } from '@/lib/device/keyboard'
import { specStage } from '@/lib/pipeline/stages/spec'
import { partsStage } from '@/lib/pipeline/stages/parts'
import { netlistStage } from '@/lib/pipeline/stages/netlist'
import { place } from '@/lib/pcb/place'
import { Customization, isCaseColor, type BoardGeometry } from '@/lib/schemas'

const ctx = { log() {} }
afterEach(() => vi.unstubAllEnvs())

describe('product generation', () => {
  const styles = ['air', 'plant', 'lamp', 'range', 'weather', 'controls']
  const shapes = ['rounded', 'puck', 'puck', 'capsule', 'pebble', 'box']
  GOLDEN_PROMPTS.forEach(({ title, prompt }, i) => {
    it(title + ' keeps its profile with a different name and no model', async () => {
      vi.stubEnv('LLM_MODE', 'replay')
      vi.stubEnv('ALLOW_UNVERIFIED_PARTS', '1')
      const { artifact: spec } = await specStage.run({ prompt, answers: {} }, ctx)
      spec.name = 'Any name'
      const design = caseDefaults(spec)
      expect(design.profile).toBe(styles[i])
      expect(design.shape).toBe(shapes[i])
      const { artifact: selection } = await partsStage.run({ spec, previous: null }, ctx)
      const { artifact: net } = await netlistStage.run(selection, ctx)
      expect(net.unassigned).toEqual([])
      const pcb = place(net)
      const sensors = pcb.parts.filter(p => p.feature === 'vent')
      if (design.profile === 'air' || design.profile === 'weather' || design.profile === 'plant') {
        expect(sensors).toHaveLength(1)
        expect(sensors[0].y).toBeCloseTo(pcb.parts.find(p => p.feature === 'display_window')!.y)
      }
      if (design.profile === 'range') {
        const optical = pcb.parts.find(p => p.feature === 'optical')!
        const buzzer = pcb.parts.find(p => p.feature === 'buzzer')!
        expect(optical.y).toBeCloseTo(buzzer.y)
        expect(Math.abs(optical.x - buzzer.x)).toBeGreaterThan(18)
      }
      if (design.profile === 'lamp') {
        const led = net.components.find(c => c.catalog_id.startsWith('ws2812'))!
        expect(led.pins.some(p => p.net === 'VBAT')).toBe(true)
      }
      if (design.profile === 'controls') {
        expect(pcb.layout).toBe('keyboard')
        expect(keyLayout(4).cols).toBe(2)
        expect(keyLayout(4).rows).toBe(2)
      }
    })
  })
})

const board: BoardGeometry = {
  outline: { width: 125, height: 90 }, thickness: 1.6, mounting_holes: [], components: [],
  edge_features: [
    { ref: 'J1', edge: 'left', center: { x: 0, y: 45 }, opening: { w: 9, h: 3 }, kind: 'usb_c', z_center: 1.5 },
    { ref: 'DS1', edge: 'face', center: { x: 60, y: 45 }, opening: { w: 22, h: 11 }, kind: 'display_window', z_center: 4 },
  ],
}

it.each([1.2, 2, 4])('keeps USB reachable on a large rounded case with %s mm walls and exports printable trim', async wall => {
  const r = await generateEnclosure(board, { ...DEFAULT_PARAMS, wall, shape: 'rounded', profile: 'air' })
  expect(r.fit.find(f => f.id === 'recess.J1')!.measured).toBeLessThanOrEqual(6.5)
  expect(r.fit.every(f => f.passed)).toBe(true)
  expect(r.trimStl!.byteLength).toBeGreaterThan(84)
  expect(r.trim!.z + r.trim!.thickness).toBeCloseTo(r.outer.h, 1)
})

it('makes a real dome with a covered LED and honors an explicit flat case', async () => {
  const b: BoardGeometry = { ...board, edge_features: [{ ...board.edge_features[1], kind: 'led', opening: { w: 3, h: 3 } }] }
  const params = { ...DEFAULT_PARAMS, profile: 'lamp' as const }
  const dome = await generateEnclosure(b, { ...params, shape: 'puck' })
  const flat = await generateEnclosure(b, { ...params, shape: 'box' })
  expect(dome.outer.h - dome.lid_z).toBeGreaterThan(45)
  expect(dome.cutouts).toHaveLength(0)
  expect(flat.cutouts[0].kind).toBe('led')
  expect(flat.outer.h - flat.lid_z).toBeCloseTo(2)
})

it('resolves defaults for orders without persisting them as manual overrides', () => {
  const c = Customization.parse({ enclosure: { color: 'orange' } })
  expect(resolvedCustom(c, { ...DEFAULT_PARAMS, shape: 'puck' }).enclosure).toMatchObject({ shape: 'puck', color: 'orange' })
  expect(c.enclosure).toEqual({ color: 'orange' })
  expect(isCaseColor('constructor')).toBe(false)
  expect(isCaseColor('__proto__')).toBe(false)
})
