/** Runs the isolated tscircuit worker (pcb-worker/render.mjs) as a child process with a hard timeout. */
import { spawn } from 'node:child_process'
import { join } from 'node:path'

export interface WorkerPart {
  ref: string; mpn: string; x: number; y: number; rotation: number
  builtin: boolean; footprint: string; body: { l: number; w: number }; edge: 'left' | 'right' | null
  pins: { number: string; name: string; net: string | null }[]
}
export interface WorkerInput { width: number; height: number; holes: { x: number; y: number; d: number }[]; parts: WorkerPart[]; route: boolean; routeRemaining?: boolean }
export interface WorkerOutput {
  copper?: import('@/lib/schemas').Copper
  ok: boolean; ms: number; stats: Record<string, number>; errors: string[]; warnings: string[]; nets: number
  routed: { traces: number; connections: number }
  pcb_svg: string; schematic_svg: string; gerbers: Record<string, string>; drill: string
  pick_place: { ref: string; x: number; y: number; rotation: number; layer: string }[]
}

const WORKER_DIR = join(process.cwd(), 'pcb-worker')

export function runPcbWorker(input: WorkerInput, timeoutMs = Number(process.env.PCB_TIMEOUT_MS ?? 120_000)): Promise<WorkerOutput> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['render.mjs'], { cwd: WORKER_DIR, stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`PCB worker timed out after ${timeoutMs / 1000}s`))
    }, timeoutMs)
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    child.on('error', (e) => { clearTimeout(timer); reject(e) })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code !== 0) return reject(new Error(`PCB worker exited ${code}: ${err.slice(-800)}`))
      try { resolve(JSON.parse(out)) } catch { reject(new Error(`PCB worker returned invalid JSON: ${err.slice(-400)}`)) }
    })
    child.stdin.end(JSON.stringify(input))
  })
}
