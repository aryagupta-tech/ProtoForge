/** Dev helper: runs the stages for one prompt in-process and prints a summary. */
import { specStage } from '../lib/pipeline/stages/spec'
import { partsStage } from '../lib/pipeline/stages/parts'
import { netlistStage } from '../lib/pipeline/stages/netlist'
import { pcbStage } from '../lib/pipeline/stages/pcb'
import { writeFileSync, mkdirSync } from 'node:fs'

const prompt = process.argv[2] ?? 'A desk sensor that shows temperature and humidity on a small screen, beeps if CO2 goes above 1000 ppm, and runs off USB-C.'
const ctx = { log: (m: string) => console.log('   ', m) }
const t = Date.now()
const spec = (await specStage.run({ prompt, answers: {} }, ctx)).artifact
console.log('spec', spec.functions.map((f) => f.id).join(','))
const sel = (await partsStage.run({ spec, previous: null }, ctx)).artifact
console.log('parts', sel.parts.length, 'unmet', JSON.stringify(sel.unmet))
const net = (await netlistStage.run(sel, ctx)).artifact
console.log('nets', net.nets.map((n) => `${n.name}(${n.connections.length})`).join(' '), '\nwarnings', net.warnings)
const pcb = (await pcbStage.run(net, ctx)).artifact
console.log('pcb', pcb.board.outline, pcb.route_note, 'traces', pcb.traces, 'errors', pcb.errors.slice(0, 5), 'ms', pcb.ms)
mkdirSync('.hallmark/try', { recursive: true })
writeFileSync('.hallmark/try/pcb.svg', pcb.pcb_svg); writeFileSync('.hallmark/try/sch.svg', pcb.schematic_svg)
console.log('gerber layers', Object.keys(pcb.gerbers).length, 'total', ((Date.now() - t) / 1000).toFixed(1), 's')
