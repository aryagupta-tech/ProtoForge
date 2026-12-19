'use client'

/**
 * Step-by-step build guide, generated from this design's own parts, case and firmware. Each
 * step lights the parts it is about in the exploded 3D model.
 */
import { useMemo, useState } from 'react'
import type { Enclosure, Firmware, Netlist, Spec } from '@/lib/schemas'
import type { PcbArtifact } from '@/lib/pipeline/stages/pcb'
import { SafeScene } from './SafeScene'

interface Step { title: string; body: string; refs: string[]; highlight: string[]; explode: number; lid: boolean }

const SMD = ['resistor', 'capacitor', 'transistor', 'regulator', 'charger', 'crystal', 'memory', 'driver', 'mcu']

function list(refs: string[], max = 10) {
  return refs.length <= max ? refs.join(', ') : `${refs.slice(0, max).join(', ')} and ${refs.length - max} more`
}

export function buildSteps(spec: Spec, netlist: Netlist, pcb: Pick<PcbArtifact, 'board'>, enclosure: Enclosure, firmware: Firmware | null, mask: string): Step[] {
  const comps = netlist.components
  const onBoard = new Set(pcb.board.components.map((c) => c.ref))
  const placed = comps.filter((c) => onBoard.has(c.ref))
  const small = placed.filter((c) => SMD.includes(c.category) || (c.category === 'sensor' && !/module/i.test(c.mpn)) || (c.category === 'led' && /0603/.test(c.catalog_id)))
  const big = placed.filter((c) => !small.includes(c))
  const off = enclosure.off_board ?? []
  const usb = comps.find((c) => c.catalog_id.startsWith('usb_c'))
  const boot = comps.find((c) => /BOOTSEL/i.test(c.role))
  const mcu = comps.find((c) => c.ref === netlist.mcu_ref)
  const family = firmware?.family ?? 'esp32'
  const insert = enclosure.params.boss_style === 'heat_set_insert'
  const shape = enclosure.params.shape ?? 'box'
  const keys = comps.filter((c) => c.catalog_id === 'kailh_hotswap_mx')
  const clicks = comps.filter((c) => c.catalog_id === 'mouse_switch_d2fc')
  const hid = firmware?.sim?.hid
  const steps: Step[] = [
    {
      title: 'Order the board',
      body: `Upload the gerbers folder from the package to any PCB fab: 2 layers, ${pcb.board.outline.width} x ${pcb.board.outline.height} mm, ${pcb.board.thickness} mm thick, ${mask} solder mask. For a fab-assembled board, also upload BOM.csv and pick_place.csv.`,
      refs: [], highlight: ['board'], explode: 1, lid: false,
    },
    {
      title: 'Solder the small parts',
      body: `${small.length} surface-mount parts: ${list(small.map((c) => c.ref))}. Start with ${mcu?.ref ?? 'the MCU'} (${mcu?.mpn ?? ''}), then the other chips, then the resistors and capacitors. Paste and hot air is easiest; 0603 parts are fine with a fine iron tip.`,
      refs: small.map((c) => c.ref), highlight: small.map((c) => c.ref), explode: 1, lid: false,
    },
    ...(big.length ? [{
      title: 'Fit the connectors, switches and modules',
      body: `${list(big.map((c) => `${c.ref} ${c.role.replace(/_/g, ' ').replace(/ \+ /g, ' and ')}`), 6)}. Solder through-hole pins from the bottom; keep modules flat against the board so they line up with the case openings.${keys.length ? ' Key switches clip into the lid later: only the hot-swap sockets are soldered now.' : ''}`,
      refs: big.map((c) => c.ref), highlight: big.map((c) => c.ref), explode: 1, lid: false,
    }] : []),
    {
      title: 'Flash the firmware',
      body: family === 'rp2040'
        ? `Hold ${boot?.ref ?? 'the BOOTSEL button'} while plugging ${usb?.ref ?? 'USB-C'} into your computer: a drive called RPI-RP2 appears. Open the firmware folder in PlatformIO (or the Arduino IDE with the Raspberry Pi Pico board) and upload.`
        : family === 'nrf52'
        ? 'Flash the Adafruit nRF52 UF2 bootloader once over SWD, then plug in USB-C and upload the firmware folder from PlatformIO or the Arduino IDE (nRF52840 DK board).'
        : `Plug ${usb?.ref ?? 'USB-C'} into your computer and upload the firmware folder from PlatformIO or the Arduino IDE (board ${firmware?.board_fqbn ?? ''}). If it does not appear, hold BOOT while plugging in.`,
      refs: [usb?.ref, boot?.ref, mcu?.ref].filter((x): x is string => !!x), highlight: [usb?.ref, boot?.ref, mcu?.ref].filter((x): x is string => !!x), explode: 1, lid: false,
    },
    {
      title: 'Print the case',
      body: `Print enclosure_base.stl floor-down and enclosure_lid.stl ${shape === 'box' ? 'plate-down' : 'rim-down'} in ${enclosure.params.color} PLA or PETG: 0.2 mm layers, 3 walls, 20% infill. Check supports in the slicer. ${enclosure.params.profile === 'lamp' && shape === 'puck' ? 'Use translucent filament for the dome. ' : ''}${enclosure.trim ? 'Print the bezel flat and glue it around the matching openings. ' : ''} Outer size ${enclosure.outer.l.toFixed(0)} x ${enclosure.outer.w.toFixed(0)} x ${enclosure.outer.h.toFixed(0)} mm, about ${enclosure.volume_cm3} cm3 of filament.`,
      refs: [], highlight: ['base', 'lid'], explode: 1, lid: true,
    },
    {
      title: insert ? 'Press in the threaded inserts' : 'Prepare the screw bosses',
      body: insert
        ? `Press ${enclosure.bosses.length} M3 heat-set inserts into the bosses with a soldering iron at about 220 C, keeping them square. Let them cool before screwing in.`
        : `Run an M3 self-tapping screw into each of the ${enclosure.bosses.length} bosses once and back it out, so the board screws go in easily later.`,
      refs: [], highlight: ['base'], explode: 1, lid: false,
    },
    ...off.map((o) => {
      const c = comps.find((x) => x.ref === o.ref)
      const lens = o.feature === 'lens_bottom'
      return {
        title: lens ? `Seat the sensor ${o.ref}` : `Place ${o.ref}`,
        body: lens
          ? `Lay the ${c?.mpn ?? 'sensor module'} on the floor with its lens in the floor opening, centred under the palm. Run its cable to the header on the board.`
          : `Lay the ${c?.mpn ?? o.ref} on the floor of the case (double-sided tape holds it) and plug its lead into the board.`,
        refs: [o.ref], highlight: [o.ref, 'base'], explode: 0.8, lid: false,
      }
    }),
    {
      title: 'Mount the board',
      body: `Lower the board onto the bosses with ${usb ? `${usb.ref} lined up with its opening in the wall` : 'its connectors facing their openings'} and fix it with ${enclosure.bosses.length} M3 x 6 mm screws.`,
      refs: [], highlight: ['board', 'base', ...pcb.board.components.map((c) => c.ref)], explode: 0.3, lid: false,
    },
    {
      title: 'Close it',
      body: shape === 'mouse'
        ? `${(enclosure.printed ?? []).some((p) => p.kind === 'side_cap') ? 'Slide the printed thumb buttons into their side openings from inside. ' : ''}Check that the two click panels of the shell rest on ${list(clicks.slice(0, 2).map((c) => c.ref)) || 'the click switches'} and the wheel sits in its slot, then press the shell down until the lip clicks into the groove.`
        : keys.length
        ? `Clip the ${keys.length} MX switches into the plate${pcb.board.edge_features.some((f) => (f.key_u ?? 1) >= 2) ? ' (the stabilizers for the long keys go in first)' : ''}, lower the plate so every switch's pins pass through the board, solder them from below, then press the plate onto the rim and add the keycaps.`
        : 'Press the lid down until the lip clicks into the groove all the way round. To open it again, lever it up gently at a short side.',
      refs: [], highlight: ['lid'], explode: 0.15, lid: true,
    },
    {
      title: 'Try it',
      body: hid
        ? `Plug it in: it appears as a ${firmware?.sim?.hid_transport === 'ble' ? 'Bluetooth' : 'USB'} ${hid} with no driver. ${hid === 'mouse' ? 'Move it on a desk and click.' : hid === 'keyboard' ? 'Press each key; edit KEYMAP in config.h to change what they send.' : 'Open a gamepad tester in your browser and move the stick.'}`
        : `Open a serial monitor at 115200 baud: it prints "${spec.name} ready", then its readings${firmware?.sim?.interval_ms ? ` every ${(firmware.sim.interval_ms / 1000).toFixed(firmware.sim.interval_ms < 1000 ? 1 : 0)} s` : ''}. Thresholds live in config.h and can be changed in Make it yours.`,
      refs: [], highlight: [], explode: 0, lid: true,
    },
  ]
  return steps
}

export function Assembly({ spec, netlist, pcb, enclosure, firmware, caseHex, maskHex, mask }: {
  spec: Spec; netlist: Netlist; pcb: Pick<PcbArtifact, 'board'>; enclosure: Enclosure; firmware: Firmware | null; caseHex: string; maskHex: string; mask: string
}) {
  const steps = useMemo(() => buildSteps(spec, netlist, pcb, enclosure, firmware, mask), [spec, netlist, pcb, enclosure, firmware, mask])
  const [i, setI] = useState(0)
  const s = steps[Math.min(i, steps.length - 1)]
  return (
    <div className="view assembly">
      <div className="scene scene--case">
        <SafeScene board={pcb.board} enclosure={enclosure} mode="case" explode={s.explode} showLid={s.lid} caseColor={caseHex} maskColor={maskHex} highlight={s.highlight} />
      </div>
      <div className="assembly__step" aria-live="polite">
        <p className="assembly__count num">Step {i + 1} of {steps.length}</p>
        <h2 className="assembly__title">{s.title}</h2>
        <p className="assembly__body">{s.body}</p>
        {s.refs.length > 0 && <p className="assembly__refs">{s.refs.slice(0, 24).map((r) => <span key={r} className="tag num">{r}</span>)}</p>}
        <div className="assembly__nav">
          <button type="button" className="btn btn--ghost btn--sm" disabled={i === 0} onClick={() => setI(i - 1)}>Back</button>
          <ol className="assembly__dots" aria-label="Steps">
            {steps.map((x, k) => (
              <li key={x.title}><button type="button" aria-label={`Step ${k + 1}: ${x.title}`} aria-current={k === i ? 'step' : undefined} onClick={() => setI(k)} /></li>
            ))}
          </ol>
          <button type="button" className="btn btn--primary btn--sm" disabled={i === steps.length - 1} onClick={() => setI(i + 1)}>Next step</button>
        </div>
      </div>
    </div>
  )
}
