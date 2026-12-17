// Installs every Arduino library the catalog's firmware fragments use (Docker build step).
// Usage: node scripts/arduino-libs.mjs <catalog parts dir>
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = process.argv[2] ?? 'lib/catalog/parts'
const libs = new Map()
for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
  const l = JSON.parse(readFileSync(join(dir, f), 'utf8')).arduino_library
  if (l && l.version !== 'core') libs.set(l.name, l.version)
}
for (const [name, version] of libs) {
  for (const spec of [`${name}@${version}`, name]) {
    try {
      execFileSync('arduino-cli', ['lib', 'install', spec], { stdio: 'inherit' })
      break
    } catch {
      console.error(`could not install ${spec}${spec.includes('@') ? '; trying the latest version' : ''}`)
    }
  }
}
