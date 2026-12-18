import { generateStructured } from '@/lib/llm'
import { FUNCTION_INFO, Spec } from '@/lib/schemas'
import type { Stage } from '../types'

export interface SpecInput {
  prompt: string
  answers: Record<string, string>
}

const SYSTEM = `You are a senior hardware requirements engineer. Turn a maker's plain-English device idea into a precise, structured requirements spec.

Rules:
- "functions" may only use these ids (id: meaning):
${Object.entries(FUNCTION_INFO).map(([id, d]) => `  ${id}: ${d}`).join('\n')}
  Map each requested capability to the id whose meaning fits and give a one-line rationale quoting the user. Add the functions a product of this kind obviously needs (a mouse needs track_surface, button_input, scroll_wheel and hid_mouse; a keyboard needs button_input and hid_keyboard; a TV remote needs button_input and ir_transmit). Do not add anything else the user did not ask for; "wifi"/"ble" only if they asked for wireless, Bluetooth or an app (a wireless mouse or keyboard uses "ble").
- Big products (laptop, monitor, TV, phone, drone, 3D printer, robot vacuum): design the parts a maker can really build here (control board, buttons, sensors, power, lights, IR, case for the electronics) and list the finished sub-assemblies that must be bought (display panel and its driver board, single-board computer, motors, speakers, large batteries) in "bought_modules" with why. Never pretend a panel, laptop mainboard or TV mainboard is designed here.
- Keyboards: put the key count in parameters as key_count. A keyboard with no stated size is a 60% layout (key_count = 61); "40%" or "ortholinear" = 48; a macro pad or numpad with no stated size = 12; otherwise the number the user gave. Per-key lighting means one LED per key.
- Mice: put the button count in parameters as button_count: 5 for a gaming mouse (left, right, middle, back, forward), 3 for a basic mouse, or the number the user gave.
- form_factor: "mouse" for a computer mouse, "keypad" for keyboards and macro pads, "remote" for remote controls, "handheld" for controllers and handheld gadgets, "wearable" for things worn on the body, "wall_mount" for wall panels, "tag" for small trackers, key finders, key fobs and AirTag-like tags, otherwise "box".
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
  version: 5,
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
