/**
 * Pure-stage cache: artifact_out is stored on disk keyed by
 * sha256(stage, stage version, canonical input). Re-running an unchanged stage is instant.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const CACHE_DIR = () => process.env.CACHE_DIR ?? join(process.cwd(), '.cache', 'stages')

/** JSON.stringify with sorted object keys, so equal inputs always hash equally. */
export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null'
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`
  const o = v as Record<string, unknown>
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`)
    .join(',')}}`
}

export function stageKey(stage: string, version: number, input: unknown): string {
  return createHash('sha256').update(`${stage}@${version}:${stableStringify(input)}`).digest('hex').slice(0, 24)
}

export function cachePath(stage: string, key: string): string {
  return join(CACHE_DIR(), stage, `${key}.json`)
}

export function readCache<T>(stage: string, key: string): T | null {
  const p = cachePath(stage, key)
  return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as { value: T }).value : null
}

export function writeCache(stage: string, key: string, value: unknown, meta: Record<string, unknown> = {}): void {
  mkdirSync(join(CACHE_DIR(), stage), { recursive: true })
  writeFileSync(cachePath(stage, key), JSON.stringify({ ...meta, written_at: new Date().toISOString(), value }, null, 2))
}
