import { getPart } from '@/lib/catalog'
import { place, type Placement } from '@/lib/pcb/place'
import { runPcbWorker, type WorkerInput, type WorkerOutput } from '@/lib/pcb/run'
import type { BoardGeometry, Netlist } from '@/lib/schemas'
import type { Stage } from '../types'

export interface PcbArtifact {
  board: BoardGeometry
  placement: Placement
  routed: boolean
  route_note: string
  traces: number
  connections: number
  errors: string[]
  warnings: string[]
  approximate_footprints: string[]
  pcb_svg: string
  schematic_svg: string
  gerbers: Record<string, string>
  drill: string
  pick_place: WorkerOutput['pick_place']
  copper?: WorkerOutput['copper']
  attempts: number
  ms: number
}

function workerInput(net: Netlist, pl: Placement, route: boolean): WorkerInput {
  const byRef = new Map(net.components.map((c) => [c.ref, c]))
  return {
    // Big boards (a keyboard's matrix) need the router to keep going past its quick preflight limit.
    width: pl.width, height: pl.height, holes: pl.holes, route, routeRemaining: true,
    parts: pl.parts.map((p) => {
      const c = byRef.get(p.ref)!
      const part = getPart(c.catalog_id)
      return {
        ref: p.ref, mpn: part.mpn, x: p.x, y: p.y, rotation: p.rotation, builtin: p.builtin,
        footprint: part.footprint, body: { l: part.dimensions_mm.l, w: part.dimensions_mm.w }, edge: p.edge === 'top' ? 'left' : p.edge === 'left' || p.edge === 'right' ? p.edge : null,
        pins: c.pins,
      }
    }),
  }
}

function geometry(pl: Placement): BoardGeometry {
  const edge_features: BoardGeometry['edge_features'] = []
  for (const p of pl.parts) {
    const part = getPart(p.catalog_id)
    const f = p.feature
    if (!f || f === 'antenna' || p.role === 'key_led' || p.role === 'middle') continue
    // Support parts (an RP2040's BOOTSEL button, a module's LED) stay inside the case.
    if (p.parent && f !== 'usb_c' && f !== 'cable' && f !== 'card') continue
    if (p.role === 'key') {
      edge_features.push({ ref: p.ref, kind: 'key', edge: 'face', center: { x: p.x, y: p.y }, opening: { w: 14, h: 14 }, z_center: p.height, key_u: p.key?.w ?? 1, label: p.key?.label })
    } else if (p.role === 'click') {
      // Pressed by the shell's click panel: a nub under the panel, no opening.
      edge_features.push({ ref: p.ref, kind: 'click', edge: 'face', center: { x: p.x, y: p.y }, opening: { w: 4, h: 4 }, z_center: p.height })
    } else if (p.role === 'wheel') {
      // The wheel turns on the encoder's shaft, beside it towards the middle of the mouse.
      edge_features.push({ ref: p.ref, kind: 'wheel', edge: 'face', center: { x: p.x, y: p.y - 9 }, opening: { w: 26, h: 9 }, z_center: p.height })
    } else if (p.role === 'side') {
      edge_features.push({ ref: p.ref, kind: 'side_button', edge: 'bottom', center: { x: p.x, y: 0 }, opening: { w: 9, h: 5 }, z_center: part.dimensions_mm.h / 2 })
    } else if (f === 'usb_c' && p.edge === 'top') {
      edge_features.push({ ref: p.ref, kind: 'usb_c', edge: 'top', center: { x: p.x, y: pl.height }, opening: { w: part.dimensions_mm.w, h: part.dimensions_mm.h }, z_center: part.dimensions_mm.h / 2 })
    } else if (f === 'usb_c') {
      edge_features.push({ ref: p.ref, kind: 'usb_c', edge: 'left', center: { x: 0, y: p.y }, opening: { w: part.dimensions_mm.w, h: part.dimensions_mm.h }, z_center: part.dimensions_mm.h / 2 })
    } else if (f === 'cable') {
      // A slot in the left wall level with the connector, for its cable or wires.
      edge_features.push({ ref: p.ref, kind: 'cable', edge: 'left', center: { x: 0, y: p.y }, opening: { w: 9, h: 6 }, z_center: 4 })
    } else if (f === 'card') {
      // Card slot in the left wall, just above the board.
      edge_features.push({ ref: p.ref, kind: 'card', edge: 'left', center: { x: 0, y: p.y }, opening: { w: 11.4, h: 2.2 }, z_center: part.dimensions_mm.h / 2 })
    } else if (f === 'lens_bottom' || f === 'side_button' || f === 'key' || f === 'wheel') {
      continue
    } else {
      const win = part.mech.window_mm
      const opening =
        f === 'display_window' && win ? { w: win.w, h: win.h }
        : f === 'vent' ? { w: part.dimensions_mm.l + 6, h: part.dimensions_mm.w + 6 }
        : f === 'buzzer' ? { w: 3, h: 3 }
        : f === 'led' ? { w: 3, h: 3 }
        : f === 'optical' ? { w: part.dimensions_mm.l + 1.5, h: part.dimensions_mm.w + 1.5 }
        : f === 'pir' ? { w: 10.6, h: 10.6 }
        : win ? { w: win.w, h: win.h }
        : f === 'ir' ? { w: 5.5, h: 5.5 }
        : { w: part.dimensions_mm.l + 0.6, h: part.dimensions_mm.w + 0.6 }
      edge_features.push({ ref: p.ref, kind: f, edge: 'face', center: { x: p.x, y: p.y }, opening, z_center: p.height })
    }
  }
  return {
    layout: pl.layout ?? 'generic',
    outline: { width: pl.width, height: pl.height },
    thickness: 1.6,
    mounting_holes: pl.holes.map((h) => ({ center: { x: h.x, y: h.y }, diameter: h.d })),
    components: pl.parts.map((p) => ({ ref: p.ref, center: { x: p.x, y: p.y }, size: { w: p.w, h: p.h }, height: p.height, side: 'top' as const })),
    edge_features,
  }
}

export const pcbStage: Stage<Netlist, PcbArtifact> = {
  id: 'pcb',
  version: 12,
  async run(net, ctx) {
    let pl = place(net)
    ctx.log(`placed ${pl.parts.length} parts on a ${pl.width} x ${pl.height} mm board, 4 x M3 holes`)
    const approx = pl.parts.filter((p) => !p.builtin).map((p) => `${p.ref} (${getPart(p.catalog_id).mpn})`)
    if (approx.length) ctx.log(`approximate footprints, verify before fab: ${approx.join(', ')}`)

    let out: WorkerOutput | null = null
    let renderedPlacement = pl
    let attempts = 0
    let note = ''
    for (let i = 0; i < 3; i++) {
      attempts++
      try {
        ctx.log(`autorouting attempt ${attempts} on ${pl.width} x ${pl.height} mm`)
        const r = await runPcbWorker(workerInput(net, pl, true), Math.max(Number(process.env.PCB_TIMEOUT_MS ?? 120_000), pl.parts.length * 4000))
        const routeErrors = r.errors.filter((e) => /rout|not_connected/i.test(e))
        ctx.log(`routed ${r.routed.traces} traces in ${(r.ms / 1000).toFixed(1)} s, ${routeErrors.length} routing errors`)
        renderedPlacement = pl
        out = r
        if (!routeErrors.length) { note = 'fully autorouted'; break }
        note = `${routeErrors.length} connection(s) left unrouted`
      } catch (e) {
        ctx.log(`attempt ${attempts} failed: ${(e as Error).message.split('\n')[0]}`)
      }
      if (i === 2) break
      // Keyboards and mice keep their layout (key pitch, click positions): no growing.
      if (pl.layout === 'keyboard' || pl.layout === 'mouse') break
      // Grow the board 10% and spread the parts with it.
      const k = 1.1
      pl = {
        ...pl, width: Math.ceil(pl.width * k), height: Math.ceil(pl.height * k),
        parts: pl.parts.map((p) => ({ ...p, x: p.edge === 'left' ? p.x : p.x * k, y: p.y * k })),
        holes: pl.holes.map((h) => ({ ...h, x: h.x === pl.width - 3.5 ? Math.ceil(pl.width * k) - 3.5 : h.x, y: h.y === pl.height - 3.5 ? Math.ceil(pl.height * k) - 3.5 : h.y })),
      }
    }
    // The case, Gerbers and preview must refer to the same routing attempt.
    if (out) pl = renderedPlacement
    if (!out) {
      ctx.log('routing did not finish; producing the placed, unrouted board so the rest of the package can build')
      note = 'placement only: autorouting did not complete'
      try {
        out = await runPcbWorker(workerInput(net, pl, false))
      } catch (e) {
        // Even the board renderer failed: keep the placement so the case, firmware and BOM still build.
        ctx.log(`board render failed (${(e as Error).message.split('\n')[0]}); continuing with the placement only`)
        out = { ok: true, ms: 0, stats: {}, errors: [`render failed: ${(e as Error).message.split('\n')[0]}`], warnings: [], nets: 0, routed: { traces: 0, connections: 0 }, pcb_svg: '', schematic_svg: '', gerbers: {}, drill: '', pick_place: [] } as unknown as WorkerOutput
      }
    }
    return {
      artifact: {
        board: geometry(pl), placement: pl, routed: note === 'fully autorouted', route_note: note,
        traces: out.routed.traces, connections: out.routed.connections, errors: out.errors, warnings: out.warnings,
        approximate_footprints: approx, pcb_svg: out.pcb_svg, schematic_svg: out.schematic_svg,
        gerbers: out.gerbers, drill: out.drill, pick_place: out.pick_place, copper: out.copper, attempts, ms: out.ms,
      },
      provider: null,
    }
  },
}
