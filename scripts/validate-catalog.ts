/**
 * Validates every catalog file against the Part schema and referential rules.
 * Exit code 1 on any schema issue. Unverified parts are listed (with their
 * outstanding fields) but do not fail the script.
 */
import { loadCatalog } from '../lib/catalog'

const { parts, issues } = loadCatalog()
console.log(`Catalog: ${parts.size} parts`)

const unverified = [...parts.values()].filter((p) => !p.verified)
if (unverified.length) {
  console.log(`\n${unverified.length} UNVERIFIED part(s) - the pipeline refuses these unless ALLOW_UNVERIFIED_PARTS=1:`)
  for (const p of unverified) console.log(`  - ${p.id} (${p.mpn}): check ${p.verify_todo.join('; ')}`)
}

if (issues.length) {
  console.error(`\n${issues.length} schema issue(s):`)
  for (const i of issues) console.error(`  - ${i.file}: ${i.message}`)
  process.exit(1)
}
console.log('\nSchema: OK')
