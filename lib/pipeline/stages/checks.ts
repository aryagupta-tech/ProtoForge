import { runChecks, type ChecksInput } from '@/lib/checks/run'
import type { CheckResult } from '@/lib/schemas'
import type { Stage } from '../types'

export const checksStage: Stage<ChecksInput, CheckResult[]> = {
  id: 'checks',
  version: 6,
  async run(input, ctx) {
    const r = runChecks(input)
    const n = (s: string) => r.filter((c) => !c.passed && c.severity === s).length
    const pl = (k: number, w: string) => `${k} ${w}${k === 1 ? '' : 's'}`
    ctx.log(`${r.length} checks: ${r.filter((c) => c.passed).length} pass, ${pl(n('error'), 'error')}, ${pl(n('warn'), 'warning')}`)
    return { artifact: r, provider: null }
  },
}
