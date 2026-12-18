/**
 * Compiles generated firmware with arduino-cli, one build at a time (a small server cannot run
 * two ESP32 builds at once), cached by a hash of the board and the sources. The pipeline does
 * not wait: it reports "compiling" and the result arrives as an updated check.
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DATA_DIR } from '@/lib/db'
import { SKETCH } from './generate'

export interface CompileResult { ok: boolean; available: boolean; log: string; ms: number; size: string | null }

const run = (cmd: string, args: string[], timeout: number) =>
  new Promise<{ code: number; out: string }>((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 16 << 20 }, (err, stdout, stderr) =>
      resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: `${stdout}${stderr}` }))
  })

const CLI = () => process.env.ARDUINO_CLI ?? 'arduino-cli'
const cacheDir = () => join(DATA_DIR, 'compile-cache')

export function compileKey(files: { path: string; content: string }[], fqbn: string) {
  const h = createHash('sha256').update(fqbn)
  for (const f of files.filter((x) => x.path.startsWith(`${SKETCH}/`))) h.update(f.path).update('\0').update(f.content)
  return h.digest('hex').slice(0, 24)
}

export function cachedCompile(files: { path: string; content: string }[], fqbn: string): CompileResult | null {
  const p = join(cacheDir(), `${compileKey(files, fqbn)}.json`)
  return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as CompileResult) : null
}

let installed: Promise<string[]> | null = null
/** Board platforms this server can build for, e.g. ["esp32:esp32", "rp2040:rp2040"]. */
export function platforms(): Promise<string[]> {
  if (!installed) installed = run(CLI(), ['core', 'list', '--format', 'json'], 20_000).then((r) => {
    if (r.code !== 0) return []
    try {
      const j = JSON.parse(r.out) as { platforms?: { id: string }[] } | { id: string }[]
      return (Array.isArray(j) ? j : j.platforms ?? []).map((p) => p.id)
    } catch { return [] }
  })
  return installed
}

async function compileNow(files: { path: string; content: string }[], fqbn: string): Promise<CompileResult> {
  const t = Date.now()
  const platform = fqbn.split(':').slice(0, 2).join(':')
  const have = await platforms()
  if (!have.includes(platform))
    return { ok: false, available: false, ms: 0, size: null, log: have.length ? `This server has no ${platform} toolchain (it builds ${have.join(', ')}). Compile with PlatformIO: platformio.ini is in the package.` : 'arduino-cli is not installed on this server, so the firmware was generated but not compiled.' }
  const dir = mkdtempSync(join(tmpdir(), 'pf-fw-'))
  try {
    for (const f of files) { mkdirSync(dirname(join(dir, f.path)), { recursive: true }); writeFileSync(join(dir, f.path), f.content) }
    const r = await run(CLI(), ['compile', '--fqbn', fqbn, '--jobs', '1', '--warnings', 'none', '--no-color', join(dir, SKETCH)], Number(process.env.COMPILE_TIMEOUT_MS ?? 600_000))
    const size = /Sketch uses (\d+) bytes \((\d+)%\)/.exec(r.out)
    return { ok: r.code === 0, available: true, ms: Date.now() - t, size: size ? `${(Number(size[1]) / 1024).toFixed(0)} KB, ${size[2]}% of flash` : null, log: r.out.split(dir).join('').slice(-6000) }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

let chain: Promise<unknown> = Promise.resolve()
/** Queue a build; resolves with the (cached) result. */
export function compileQueued(files: { path: string; content: string }[], fqbn: string): Promise<CompileResult> {
  const hit = cachedCompile(files, fqbn)
  if (hit) return Promise.resolve(hit)
  const job = chain.then(async () => {
    const again = cachedCompile(files, fqbn)
    if (again) return again
    const r = await compileNow(files, fqbn)
    if (r.available) {
      mkdirSync(cacheDir(), { recursive: true })
      writeFileSync(join(cacheDir(), `${compileKey(files, fqbn)}.json`), JSON.stringify(r))
    }
    return r
  })
  chain = job.catch(() => {})
  return job
}
