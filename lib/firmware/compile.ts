/** Compiles with arduino-cli when it is installed; otherwise reports that it did not compile. */
import { execFile } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { SKETCH } from './generate'

const run = (cmd: string, args: string[], timeout: number) =>
  new Promise<{ code: number; out: string }>((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 8 << 20 }, (err, stdout, stderr) =>
      resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: `${stdout}${stderr}` }))
  })

export async function compileFirmware(files: { path: string; content: string }[], fqbn: string) {
  const cli = process.env.ARDUINO_CLI ?? 'arduino-cli'
  const probe = await run(cli, ['version'], 10_000)
  if (probe.code !== 0) return { ok: false, available: false, log: 'arduino-cli is not installed on this server, so the firmware was generated but not compiled.' }
  const dir = mkdtempSync(join(tmpdir(), 'pf-fw-'))
  try {
    for (const f of files) { mkdirSync(dirname(join(dir, f.path)), { recursive: true }); writeFileSync(join(dir, f.path), f.content) }
    const r = await run(cli, ['compile', '--fqbn', fqbn, join(dir, SKETCH)], Number(process.env.COMPILE_TIMEOUT_MS ?? 240_000))
    return { ok: r.code === 0, available: true, log: r.out.slice(-6000) }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
