import { generateStructured } from '@/lib/llm'
import { FUNCTION_IDS, Spec } from '@/lib/schemas'
import type { Stage } from '../types'

export interface SpecInput {
  prompt: string
  answers: Record<string, string>
}

const SYSTEM = `You are a senior hardware requirements engineer. Turn a maker's plain-English device idea into a precise, structured requirements spec.

Rules:
- "functions" may only use these ids: ${FUNCTION_IDS.join(', ')}. Map each requested capability to one id and give a one-line rationale quoting the user. Do not add functions the user did not ask for, except "wifi"/"ble" only if they asked for wireless or an app.
- Never name specific part numbers, chips or modules. Part selection happens later from a verified catalog.
- A plain light or indicator is "status_led"; use "rgb_led" only when the user wants colour or several addressable LEDs.
- power.source: "usb_c" unless the user asks for a battery ("lipo") or coin cell ("coin_cell"). target_runtime_hours only for batteries.
- constraints.max_size_mm and constraints.cost_ceiling_usd must be null unless the user explicitly stated a size or budget. Never invent limits.
- Put every numeric threshold or setting the firmware needs into "parameters" (e.g. co2_alert_ppm = 1000 ppm, sample_interval_s).
- Anything you inferred rather than read from the request goes into "assumptions" as a short sentence.
- open_questions: at most 2, only for things that materially change the hardware. Mark blocking=true ONLY if no reasonable default exists; otherwise give the default_answer you will assume.
- Keep "name" short and product-like (max 4 words). Keep everything concise.`

export const specStage: Stage<SpecInput, Spec> = {
  id: 'spec',
  version: 3,
  async run(input, ctx) {
    const answers = Object.entries(input.answers)
    const user =
      `Device request:\n"""${input.prompt.trim()}"""` +
      (answers.length ? `\n\nAnswers to your earlier questions:\n${answers.map(([q, a]) => `- ${q}: ${a}`).join('\n')}\nDo not ask these again.` : '')
    const r = await generateStructured({
      task: 'spec',
      schema: Spec,
      system: SYSTEM,
      user,
      log: ctx.log,
      validate: (s) => {
        const errs: string[] = []
        const ids = s.functions.map((f) => f.id)
        if (new Set(ids).size !== ids.length) errs.push('functions: each id must appear only once')
        const said = input.prompt.toLowerCase()
        if (s.constraints.cost_ceiling_usd !== null && !/\$|usd|dollar|budget|cost|cheap|price|under \d/.test(said))
          errs.push('constraints.cost_ceiling_usd must be null: the user did not state a budget')
        if (s.constraints.max_size_mm !== null && !/\bmm\b|\bcm\b|inch|size|small|tiny|compact|fit/.test(said))
          errs.push('constraints.max_size_mm must be null: the user did not state a size')
        if (s.power.source === 'usb_c' && s.power.target_runtime_hours !== null)
          errs.push('power.target_runtime_hours must be null for usb_c power')
        return errs
      },
    })
    ctx.log(`spec by ${r.provider} (${r.model}) in ${r.attempts} attempt(s)`)
    return { artifact: r.data, provider: `${r.provider}:${r.model}` }
  },
}
