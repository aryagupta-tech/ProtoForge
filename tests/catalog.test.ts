import { describe, expect, it } from 'vitest'
import { stableStringify, stageKey } from '@/lib/cache'
import { loadCatalog } from '@/lib/catalog'

describe('catalog', () => {
  it('every part file passes the schema and references existing support parts', () => {
    const { parts, issues } = loadCatalog()
    expect(issues).toEqual([])
    expect(parts.size).toBeGreaterThanOrEqual(10)
  })
  it('covers every function golden prompt #1 needs', () => {
    const tags = new Set([...loadCatalog().parts.values()].flatMap((p) => p.capability_tags))
    for (const f of ['sense_temperature', 'sense_humidity', 'sense_co2', 'display_text', 'audible_alert', 'mcu', 'regulator_3v3', 'power_input_usb_c'])
      expect(tags.has(f), f).toBe(true)
  })
})

describe('stage cache keys', () => {
  it('are independent of object key order and change with version', () => {
    expect(stableStringify({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe(stableStringify({ a: [2, { c: 2, d: 1 }], b: 1 }))
    expect(stageKey('s', 1, { a: 1 })).not.toBe(stageKey('s', 2, { a: 1 }))
  })
})
