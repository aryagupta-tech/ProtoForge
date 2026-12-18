import { afterEach, describe, expect, it, vi } from 'vitest'
import { GOLDEN_PROMPTS } from '@/app/golden'
import { parseGerber } from '@/app/gerber'
import { specStage } from '@/lib/pipeline/stages/spec'

afterEach(() => vi.unstubAllEnvs())

describe('studio examples', () => {
  it.each(GOLDEN_PROMPTS)('can start $title without a provider', async ({ prompt, title }) => {
    vi.stubEnv('LLM_MODE', 'replay')
    const { artifact } = await specStage.run({ prompt, answers: {} }, { log() {} })
    expect(artifact.functions.length).toBeGreaterThan(0)
    expect(artifact.open_questions.some(q => q.blocking)).toBe(false)
    if (title === 'Macro pad') expect(artifact.form_factor).toBe('keypad')
  })
})

it('reads signed corners as positions in a rounded Gerber aperture', () => {
  const { prims } = parseGerber('%ADD33ROUNDRECT,0.125X-0.475X0.75X0.475X0.75X0.475X-0.75X-0.475X-0.75*%\nD33*\nX1000000Y1000000D03*')
  expect(prims).toEqual([{ t: 'flash', x: 1, y: 1, ap: { kind: 'R', w: 1.2, h: 1.75, r: 0.125 } }])
})
