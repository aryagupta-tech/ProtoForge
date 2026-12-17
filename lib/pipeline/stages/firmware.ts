import { cachedCompile } from '@/lib/firmware/compile'
import { generateFirmware } from '@/lib/firmware/generate'
import type { Firmware, Netlist, Spec } from '@/lib/schemas'
import type { Stage } from '../types'

export interface FirmwareInput { spec: Spec; netlist: Netlist }

export const firmwareStage: Stage<FirmwareInput, Firmware> = {
  id: 'firmware',
  version: 7,
  async run({ spec, netlist }, ctx) {
    const g = generateFirmware(spec, netlist)
    ctx.log(`generated ${g.files.length} files; libraries: ${g.libraries.map((l) => `${l.name} ${l.version}`).join(', ') || 'none'}`)
    ctx.log(`alarm rule: ${g.alarm}`)
    ctx.log(`target: ${g.mcu} (${g.fqbn})${g.hid ? `; acts as a ${g.hid}` : ''}; power: ${g.power.note}`)
    // Compiling takes minutes on a small server: a cached result is used now, otherwise the build is queued after the run.
    const hit = cachedCompile(g.files, g.fqbn)
    const c = hit
      ? { ok: hit.ok, log: hit.log, available: hit.available, size: hit.size, status: (hit.ok ? 'ok' : hit.available ? 'failed' : 'unavailable') as 'ok' | 'failed' | 'unavailable' }
      : { ok: false, log: 'queued: compiling with arduino-cli after the design is packaged', available: false, size: null, status: 'pending' as const }
    ctx.log(hit ? (hit.ok ? `compiled with arduino-cli${hit.size ? ` (${hit.size})` : ''}` : hit.available ? 'arduino-cli compile failed' : 'not compiled here') : 'compile queued')
    return {
      artifact: {
        board_fqbn: g.fqbn, files: g.files, libraries: g.libraries, compile: { ok: c.ok, log: c.log, binary_path: null, attempts: c.available ? 1 : 0, status: c.status, size: c.size },
        family: g.family, hid: g.hid, sim: g.sim, power: g.power,
      },
      provider: null,
    }
  },
}
