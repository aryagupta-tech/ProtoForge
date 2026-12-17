import { compileFirmware } from '@/lib/firmware/compile'
import { FQBN, generateFirmware } from '@/lib/firmware/generate'
import type { Firmware, Netlist, Spec } from '@/lib/schemas'
import type { Stage } from '../types'

export interface FirmwareInput { spec: Spec; netlist: Netlist }

export const firmwareStage: Stage<FirmwareInput, Firmware> = {
  id: 'firmware',
  version: 2,
  async run({ spec, netlist }, ctx) {
    const g = generateFirmware(spec, netlist)
    ctx.log(`generated ${g.files.length} files; libraries: ${g.libraries.map((l) => `${l.name} ${l.version}`).join(', ') || 'none'}`)
    ctx.log(`alarm rule: ${g.alarm}`)
    const c = await compileFirmware(g.files)
    ctx.log(c.available ? (c.ok ? 'compiled with arduino-cli' : 'arduino-cli compile failed') : 'not compiled: arduino-cli unavailable')
    return {
      artifact: { board_fqbn: FQBN, files: g.files, libraries: g.libraries, compile: { ok: c.ok, log: c.log, binary_path: null, attempts: c.available ? 1 : 0 } },
      provider: null,
    }
  },
}
