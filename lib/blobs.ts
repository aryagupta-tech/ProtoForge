/** Content-addressed file store for large binary artifacts (STLs, zips). */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR } from '@/lib/db'

const dir = () => join(DATA_DIR, 'blobs')

export function putBlob(data: Buffer | Uint8Array, ext: string): string {
  const name = `${createHash('sha256').update(data).digest('hex').slice(0, 32)}.${ext}`
  mkdirSync(dir(), { recursive: true })
  const p = join(dir(), name)
  if (!existsSync(p)) writeFileSync(p, data)
  return name
}

export function getBlob(name: string): Buffer | null {
  if (!/^[a-f0-9]{32}\.[a-z0-9]{2,5}$/.test(name)) return null
  const p = join(dir(), name)
  return existsSync(p) ? readFileSync(p) : null
}
