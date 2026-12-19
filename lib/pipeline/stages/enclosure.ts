import { putBlob } from '@/lib/blobs'
import { DEFAULT_PARAMS, generateEnclosure, type OffBoard } from '@/lib/enclosure/generate'
import { caseColorName, type BoardGeometry, type Enclosure, type EnclosureParams } from '@/lib/schemas'
import type { Stage } from '../types'

export interface EnclosureInput { board: BoardGeometry; label: string; off_board: OffBoard[]; options?: Partial<Pick<EnclosureParams, 'profile' | 'wall' | 'corner_radius' | 'fit' | 'boss_style' | 'color' | 'shape' | 'mount' | 'finish'>> }

export const enclosureStage: Stage<EnclosureInput, Enclosure> = {
  id: 'enclosure',
  version: 16,
  async run({ board, label, off_board, options }, ctx) {
    const params = { ...DEFAULT_PARAMS, ...options, label: label.slice(0, 24) }
    ctx.log(`${board.layout === 'keyboard' ? 'keyboard' : params.shape} case${params.mount !== "none" ? ` (${params.mount} mount)` : ""} around a ${board.outline.width} x ${board.outline.height} mm board: ${params.wall} mm walls, ${params.corner_radius} mm corners, ${params.fit} snap-fit lid, ${params.boss_style.replace(/_/g, ' ')} bosses, ${caseColorName(params.color)} ${params.finish} filament`)
    const r = await generateEnclosure(board, params, off_board)
    const base = putBlob(r.base, 'stl')
    const lid = putBlob(r.lid, 'stl')
    const trim = r.trimStl ? putBlob(r.trimStl, 'stl') : undefined
    const parts = r.parts ? putBlob(r.parts, 'stl') : undefined
    const failed = r.fit.filter((f) => !f.passed)
    ctx.log(`base ${r.triangles.base} triangles, lid ${r.triangles.lid}; ${r.cutouts.length} cutouts; fit ${r.fit.length - failed.length}/${r.fit.length} checks pass`)
    return {
      artifact: {
        params, origin_x: r.origin_x, trim: r.trim, outer: r.outer, inner: r.inner, bosses: r.bosses, cutouts: r.cutouts,
        files: { ...(trim ? { trim_stl: trim } : {}), base_stl: base, lid_stl: lid, ...(parts ? { parts_stl: parts } : {}) }, printed: r.printed, lid_t: r.lid_t, board_offset: r.board_offset, lid_z: r.lid_z, fit: r.fit, triangles: r.triangles, volume_cm3: r.volume_cm3, off_board: r.off_board,
      },
      provider: null,
    }
  },
}
