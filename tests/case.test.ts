import { describe, expect, it } from 'vitest'
import { DEFAULT_PARAMS, generateEnclosure } from '@/lib/enclosure/generate'
import { customFromEdit } from '@/lib/pipeline/edit'
import { CASE_SHAPES, Customization, caseColorName, caseStops, isCaseColor, shapeFor, type BoardGeometry } from '@/lib/schemas'

/** A 60 x 36 mm board with USB-C on the left edge, a button and an LED on top, M3 holes in the corners. */
const board: BoardGeometry = {
  outline: { width: 60, height: 36 }, thickness: 1.6,
  mounting_holes: [[3.5, 3.5], [56.5, 3.5], [3.5, 32.5], [56.5, 32.5]].map(([x, y]) => ({ center: { x, y }, diameter: 3.2 })),
  components: [
    { ref: 'U1', center: { x: 40, y: 18 }, size: { w: 13, h: 16 }, height: 2.4 },
    { ref: 'J1', center: { x: 3.7, y: 18 }, size: { w: 7.4, h: 9 }, height: 3.3 },
    { ref: 'SW1', center: { x: 22, y: 24 }, size: { w: 6, h: 6 }, height: 3.5 },
  ],
  edge_features: [
    { ref: 'J1', kind: 'usb_c', edge: 'left', center: { x: 0, y: 18 }, z_center: 1.6, opening: { w: 9.2, h: 3.6 } },
    { ref: 'SW1', kind: 'button', edge: 'face', center: { x: 22, y: 24 }, z_center: 3.5, opening: { w: 6, h: 6 } },
  ],
} as unknown as BoardGeometry

describe('case colours', () => {
  it('accepts filament names, any hex colour and gradients, and nothing else', () => {
    for (const ok of ['black', '#3a7bd5', '#FFAA00', 'grad:#ff5f6d>#ffc371', 'grad:#000000>#111111>#222222>#333333>#444444']) expect(isCaseColor(ok)).toBe(true)
    for (const bad of ['', 'navy', '#fff', '3a7bd5', 'grad:#ff5f6d', 'grad:#000000>#111111>#222222>#333333>#444444>#555555', 'grad:red>blue', '<script>'])
      expect(isCaseColor(bad)).toBe(false)
    expect(caseStops('grad:#FF5F6D>#ffc371')).toEqual(['#ff5f6d', '#ffc371'])
    expect(caseStops('nonsense')).toHaveLength(1)
    expect(caseColorName('grad:#ff5f6d>#ffc371')).toBe('sunset gradient (#ff5f6d to #ffc371)')
    expect(Customization.safeParse({ enclosure: { color: 'grad:#ff0000>#0000ff', finish: 'silk', shape: 'puck' } }).success).toBe(true)
    expect(Customization.safeParse({ enclosure: { color: 'url(x)' } }).success).toBe(false)
  })

  it('applies a chat edit only when its colour is valid', () => {
    const base = { parts: {}, parameters: {}, enclosure: {}, board: {} }
    expect(customFromEdit(base, { case_color: '#12ab34', case_shape: 'pebble', board_color: null, case_finish: 'gloss' }).enclosure).toEqual({ color: '#12ab34', shape: 'pebble', finish: 'gloss' })
    expect(customFromEdit(base, { case_color: 'sky blue', case_shape: null, board_color: null }).enclosure).toEqual({})
  })

  it('gives a tracker a puck and a generic gadget a rounded case, never a plain box by default', () => {
    expect(shapeFor('tag').shape).toBe('puck')
    expect(shapeFor('box').shape).toBe('rounded')
    expect(shapeFor('handheld').shape).toBe('pebble')
    expect(shapeFor('remote').shape).toBe('capsule')
    expect(shapeFor('mouse').shape).toBe('mouse')
  })
})

describe('case shapes', () => {
  for (const shape of CASE_SHAPES.filter((s) => s !== 'mouse')) {
    for (const battery of [false, true]) {
      it(`${shape}${battery ? ' with a battery' : ''}: the board, its USB-C plug and every part fit`, async () => {
        const off = battery ? [{ ref: 'BT1', l: 35, w: 30, h: 5, feature: null }] : []
        const r = await generateEnclosure(board, { ...DEFAULT_PARAMS, shape }, off)
        const failed = r.fit.filter((f) => !f.passed).map((f) => `${f.id}: ${f.message}`)
        expect(failed).toEqual([])
        expect(r.fit.find((f) => f.id === 'recess.J1')!.measured!).toBeLessThanOrEqual(6.5)
        expect(r.triangles.base).toBeGreaterThan(12)
        if (shape !== 'box') expect(r.outer.h).toBeGreaterThan(r.lid_z + (r.lid_t ?? 2)) // a domed top
      })
    }
  }

  it('fits a tiny board and a large one in every soft shape, quickly', async () => {
    const scale = (k: number) => ({
      ...board, outline: { width: 60 * k, height: 36 * k },
      mounting_holes: board.mounting_holes.map((h) => ({ ...h, center: { x: h.center.x * k, y: h.center.y * k } })),
      components: board.components.map((c) => ({ ...c, center: { x: c.center.x * k, y: c.center.y * k }, size: { w: Math.min(c.size.w, 60 * k / 3), h: Math.min(c.size.h, 36 * k / 3) } })),
      edge_features: board.edge_features.map((f) => ({ ...f, center: { x: f.center.x * k, y: f.center.y * k } })),
    }) as BoardGeometry
    for (const k of [0.45, 3]) for (const shape of ['pebble', 'puck', 'capsule'] as const) {
      const t = Date.now()
      const r = await generateEnclosure(scale(k), { ...DEFAULT_PARAMS, shape })
      expect(r.fit.filter((f) => !f.passed).map((f) => `${k} ${shape} ${f.id}: ${f.message}`)).toEqual([])
      expect(Date.now() - t).toBeLessThan(5000)
    }
  })

  it('makes a near-square board a round puck', async () => {
    const sq = { ...board, outline: { width: 36, height: 34 }, components: board.components.filter((c) => c.ref !== 'U1') } as BoardGeometry
    const r = await generateEnclosure(sq, { ...DEFAULT_PARAMS, shape: 'puck' })
    // round, apart from the flat face cut in front of the USB-C port
    expect(Math.abs(r.outer.w - r.outer.l)).toBeLessThan(12)
    expect(r.fit.filter((f) => !f.passed)).toEqual([])
  })
})
