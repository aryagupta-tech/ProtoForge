import { z } from 'zod'
import { Severity } from './common'

export const CheckResult = z.object({
  id: z.string(),
  stage: z.string(),
  severity: Severity,
  passed: z.boolean(),
  message: z.string(),
  fix_suggestion: z.string().nullable(),
  auto_fixable: z.boolean(),
})
export type CheckResult = z.infer<typeof CheckResult>
