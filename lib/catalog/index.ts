import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Part } from '@/lib/schemas'
import type { FunctionId } from '@/lib/schemas'

const PARTS_DIR = join(process.cwd(), 'lib', 'catalog', 'parts')

export interface CatalogIssue { file: string; message: string }

export interface Catalog {
  parts: Map<string, Part>
  issues: CatalogIssue[]
}

/** Load and schema-check every catalog file. Invalid files are reported, never silently used. */
export function loadCatalog(dir = PARTS_DIR): Catalog {
  const parts = new Map<string, Part>()
  const issues: CatalogIssue[] = []
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
    let raw: unknown
    try {
      raw = JSON.parse(readFileSync(join(dir, file), 'utf8'))
    } catch (e) {
      issues.push({ file, message: `invalid JSON: ${(e as Error).message}` })
      continue
    }
    const parsed = Part.safeParse(raw)
    if (!parsed.success) {
      for (const i of parsed.error.issues) issues.push({ file, message: `${i.path.join('.')}: ${i.message}` })
      continue
    }
    const part = parsed.data
    if (`${part.id}.json` !== file) issues.push({ file, message: `id "${part.id}" does not match file name` })
    if (parts.has(part.id)) issues.push({ file, message: `duplicate id ${part.id}` })
    parts.set(part.id, part)
  }
  // Referential integrity: every support part must exist.
  for (const p of parts.values()) {
    for (const s of p.support_parts) {
      if (!parts.has(s.catalog_id)) issues.push({ file: `${p.id}.json`, message: `support part ${s.catalog_id} not in catalog` })
    }
  }
  return { parts, issues }
}

let cached: Catalog | null = null
export function catalog(): Catalog {
  if (!cached) cached = loadCatalog()
  return cached
}

/**
 * Unverified parts are refused unless ALLOW_UNVERIFIED_PARTS=1 (development only).
 * When allowed, the pipeline still emits a warning check listing them.
 */
export function allowUnverified(): boolean {
  return process.env.ALLOW_UNVERIFIED_PARTS === '1'
}

export function usableParts(): Part[] {
  return [...catalog().parts.values()].filter((p) => p.verified || allowUnverified())
}

export function getPart(id: string): Part {
  const p = catalog().parts.get(id)
  if (!p) throw new Error(`Part "${id}" is not in the catalog`)
  return p
}

/** Candidate parts that can provide a device function (tag match, done in code, never by the LLM). */
export function candidatesFor(fn: FunctionId): Part[] {
  return usableParts().filter((p) => p.capability_tags.includes(fn) && p.category !== 'mcu')
}

export function mcuCandidates(connectivity: 'none' | 'wifi' | 'ble'): Part[] {
  return usableParts().filter(
    (p) => p.category === 'mcu' && (connectivity === 'none' || p.capability_tags.includes(connectivity)),
  )
}

/** Compact view of a part for LLM prompts: only what is needed to choose, nothing it could copy wrongly. */
export function partSummary(p: Part) {
  return {
    catalog_id: p.id,
    mpn: p.mpn,
    description: p.description,
    capabilities: p.capability_tags,
    supply_v: [p.supply_voltage_min, p.supply_voltage_max],
    current_typ_mA: p.current_typ_mA,
    size_mm: p.dimensions_mm,
    unit_price_usd: p.price_usd[0].unit_usd,
    notes: p.notes,
  }
}
