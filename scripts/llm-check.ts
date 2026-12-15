/**
 * Calls every configured provider individually with the real Spec schema and
 * reports latency, model and validity. Run: npm run llm-check
 */
import { generateStructured, providersFromEnv } from '../lib/llm'
import { Spec } from '../lib/schemas'

const prompt =
  'A desk sensor that shows temperature and humidity on a small screen, beeps if CO2 goes above 1000 ppm, and runs off USB-C.'

const providers = providersFromEnv()
if (!providers.length) {
  console.error('No providers configured. Fill NEXUS_API_KEY and/or GROQ_API_KEY in .env')
  process.exit(1)
}
for (const p of providers) {
  const t = Date.now()
  try {
    const r = await generateStructured({
      task: `llm-check-${p.id}`,
      schema: Spec,
      system: 'Turn the device idea into a requirements spec. Be concise. Never name specific chips.',
      user: prompt,
      providers: [p],
      log: (m) => console.log(`  ${m}`),
    })
    console.log(`OK   ${p.id}: ${r.model}, ${r.attempts} attempt(s), ${((Date.now() - t) / 1000).toFixed(1)}s -> "${r.data.name}", functions: ${r.data.functions.map((f) => f.id).join(', ')}`)
  } catch (e) {
    console.log(`FAIL ${p.id} after ${((Date.now() - t) / 1000).toFixed(1)}s: ${(e as Error).message} ${((e as { details?: string[] }).details ?? []).join(' | ')}`)
  }
}
