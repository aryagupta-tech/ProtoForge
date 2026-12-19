'use client'

import { useRef, useState, type CSSProperties } from 'react'
import { ArrowRight, ArrowUpRight, Box, ChevronLeft, ChevronRight, CirclePlay, CircuitBoard, FolderClosed, Github, Layers, Package, RotateCcw, X } from 'lucide-react'
import { GOLDEN_PROMPTS } from '../golden'
import { MyDevices } from './MyDevices'

const accents = [
  ['Tangerine', '#ff6029', 0],
  ['Sage', '#95d593', 103],
  ['Sky', '#72bafa', 193],
  ['Lilac', '#b198ff', 242],
  ['Rose', '#ff80a8', 310],
] as const

/** Pre-rendered orthographic layers keep the studio usable without WebGL. */
export function Preview() {
  const [accent, setAccent] = useState(0)
  const [spread, setSpread] = useState(0)
  return (
    <section className="preview" aria-label="Interactive macro pad concept">
      <div className="model" style={{ '--lift': spread / 100, '--hue': accents[accent][2] + 'deg' } as CSSProperties}>
        <button type="button" aria-label={spread ? 'Assemble macro pad' : 'Explode macro pad'} className="model__scene"
          onClick={() => setSpread(spread ? 0 : 100)}>
          {[0,1,2].map(i => <img key={i} src={`/studio/layer${i}.webp`} alt="" width="1500" height="1500" draggable={false} fetchPriority="high" />)}
        </button>
      </div>
      <div className="dial" aria-label="Preview controls">
        <div className="dial__heading"><Box size={16} /> Macro pad
          <button type="button" className="icon-action" title="Reset preview" aria-label="Reset preview" onClick={() => { setSpread(0); setAccent(0) }}><RotateCcw size={14}/></button>
        </div>
        <div className="dial__row">
          <label className="scrub" style={{ '--fill': spread + '%' } as CSSProperties}>
            <Layers size={14}/> Explode <span>{spread}%</span>
            <input type="range" min="0" max="100" value={spread} aria-label="Explode macro pad layers" aria-valuetext={spread + '%'}
              onChange={e => setSpread(+e.target.value)} />
          </label>
          <div className="dial__palette" role="group" aria-label="Accent colour">
            {accents.map(([name, color], i) => (
              <button type="button" key={name} aria-label={name} title={name} aria-pressed={accent === i}
                style={{ '--paint': color } as CSSProperties} onClick={() => setAccent(i)} />
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}

const steps = [
  [CircuitBoard, 'Describe your device', 'Tell us what it should do, how it gets power and any size limits. Start with an example or write your own brief.'],
  [Box, 'Explore and adjust', 'Inspect the circuit board, pull the case apart and try the firmware. Ask the assistant for changes or fine-tune the settings yourself.'],
  [Package, 'Get the files or request a build', 'Review checks and estimated costs before ordering. We confirm the price by email before making and shipping your device.'],
] as const

export function StudioNav({ onOpen, onStart }: { onOpen: (id: string) => void; onStart: () => void }) {
  const modal = useRef<HTMLDialogElement>(null)
  const [panel, setPanel] = useState<'help' | 'devices' | null>(null)
  function show(which: 'help' | 'devices') {
    setPanel(which)
    modal.current?.showModal()
  }
  return (
    <nav className="studio-nav" aria-label="Studio">
      <button type="button" className="nav-action" aria-label="How it works" onClick={() => show('help')}><CirclePlay size={17}/>How it works</button>
      <a href="https://github.com/aryagupta-tech/ProtoForge" target="_blank" rel="noopener noreferrer" aria-label="ProtoForge on GitHub" className="nav-action nav-git"><Github size={17}/>GitHub<ArrowUpRight size={14}/></a>
      <button type="button" className="btn btn--primary" onClick={() => show('devices')}><FolderClosed size={16}/>My devices</button>
      <dialog ref={modal} aria-labelledby="panel-label" className="studio-modal" onClose={() => setPanel(null)}
        onClick={e => { if (e.target === modal.current) modal.current.close() }}>
        <div className="modal-body">
          <div className="modal-head">
            <h2 id="panel-label">{panel === 'help' ? 'How it works' : 'My devices'}</h2>
            <button className="icon-action" type="button" aria-label="Close" onClick={() => modal.current?.close()}><X size={18}/></button>
          </div>
          {panel === 'help' ? steps.map(([Icon,title,description]) => (
            <div className="guide" key={title}><Icon size={22}/><div><h3>{title}</h3><p>{description}</p></div></div>
          )) : panel === 'devices' && <MyDevices onOpen={id => { modal.current?.close(); onOpen(id) }} />}
          <button type="button" className="btn btn--primary" onClick={() => { modal.current?.close(); onStart() }}>Start designing <ArrowRight size={16}/></button>
        </div>
      </dialog>
    </nav>
  )
}

// Captured from the assembled Case view of each generated example.
const samples = ['air','plant','light','parking','weather','pad']
export function Examples({ onChoose, disabled }: { onChoose: (prompt: string) => void; disabled: boolean }) {
  const [start, setStart] = useState(0)
  const slide = (by: number) => setStart(s => (s + by + samples.length) % samples.length)
  return (
    <section className="examples" aria-labelledby="examples-title">
      <div className="examples__head">
        <h2 id="examples-title">Start with an example</h2>
        <button className="icon-action" aria-label="Previous examples" onClick={() => slide(-1)}><ChevronLeft size={17}/></button>
        <button className="icon-action" aria-label="Next examples" onClick={() => slide(1)}><ChevronRight size={17}/></button>
      </div>
      <div className="examples__list">
        {[0,1,2,3].map(index => {
          const i = (start + index) % samples.length
          const sample = GOLDEN_PROMPTS[i]
          return <button className="example" type="button" key={sample.title} disabled={disabled} onClick={() => onChoose(sample.prompt)} title={sample.prompt}>
            <img src={`/studio/${samples[i]}.webp`} width={82} height={82} alt=""/>
            <span>{sample.title}</span><ArrowUpRight size={16}/>
          </button>
        })}
      </div>
    </section>
  )
}
