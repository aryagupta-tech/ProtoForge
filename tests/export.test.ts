import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { expect, it, vi } from 'vitest'
import { GOLDEN_PROMPTS } from '@/app/golden'
import type { CompileResult } from '@/lib/firmware/compile'
import type { CheckResult } from '@/lib/schemas'

vi.mock('@/lib/pcb/run', () => ({
  runPcbWorker: async () => ({
    ms: 0, errors: [], warnings: [], routed: { traces: 1, connections: 1 }, pcb_svg: '', schematic_svg: '',
    gerbers: {}, drill: '', pick_place: [],
  }),
}))

it('updates the downloaded ZIP after compilation and ignores a superseded build with identical firmware', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'protoforge-export-'))
  vi.stubEnv('DATA_DIR', dir)
  vi.stubEnv('CACHE_DIR', join(dir, 'cache'))
  vi.stubEnv('LLM_MODE', 'replay')
  vi.stubEnv('ALLOW_UNVERIFIED_PARTS', '1')
  const { getDb, createProject } = await import('@/lib/db')
  const { getBlob } = await import('@/lib/blobs')
  const { runPipeline, artifactPath } = await import('@/lib/pipeline/orchestrator')
  const compiler = await import('@/lib/firmware/compile')
  const queue = vi.spyOn(compiler, 'compileQueued')
  function job() {
    let resolve!: (value: CompileResult) => void
    const promise = new Promise<CompileResult>(done => { resolve = done })
    return { resolve, promise }
  }
  const first = job()
  const second = job()
  queue.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  const id = 'download'
  const prompt = GOLDEN_PROMPTS[2].prompt
  const load = async () => {
    const { zip } = JSON.parse(readFileSync(artifactPath(id, 'export'), 'utf8'))
    const archive = await JSZip.loadAsync(getBlob(zip)!, { checkCRC32: true })
    const read = (file: string) => archive.file(new RegExp('/' + file + '$'))[0].async('string')
    const checks: CheckResult[] = JSON.parse(await read('checks.json'))
    return { report: await read('README.md'), check: checks.find(c => c.id === 'firmware.compile') }
  }
  try {
    createProject(id, prompt)
    await runPipeline(id, { prompt, answers: {} })
    expect((await load()).report).toContain('compilation pending')
    await runPipeline(id, { prompt, answers: {} }, { enclosure: { finish: 'silk' } })
    expect(queue).toHaveBeenCalledTimes(2)
    const result = { ok: true, available: true, log: '', ms: 20, size: '61 KB' }
    second.resolve(result)
    await vi.waitFor(async () => expect((await load()).check?.passed).toBe(true))
    first.resolve({ ...result, ok: false, log: 'error: old result' })
    await first.promise
    const { report, check } = await load()
    expect(report).toContain('silk filament')
    expect(report).toContain('Firmware: compiles')
    expect(check?.message).toContain('61 KB')
    expect(check?.passed).toBe(true)
  } finally {
    queue.mockRestore()
    getDb().close()
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  }
}, 15000)
