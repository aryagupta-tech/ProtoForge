type Ap = { kind: 'C'; d: number } | { kind: 'R'; w: number; h: number; r: number }
export type Prim = { t: 'flash'; x: number; y: number; ap: Ap } | { t: 'line'; x1: number; y1: number; x2: number; y2: number; w: number }
export interface Layer { prims: Prim[]; negative: boolean }

export function parseGerber(text: string): Layer {
  const aps = new Map<string, Ap>()
  const prims: Prim[] = []
  let cur: Ap | null = null
  let x = 0, y = 0
  let scale = 1e6
  const negative = /FilePolarity,Negative/.test(text)
  for (const raw of text.split(/\*%?\s*\n?|\n/)) {
    const s = raw.replace(/^%/, '').trim()
    if (!s) continue
    const fs = /^FSLAX(\d)(\d)Y/.exec(s)
    if (fs) { scale = 10 ** Number(fs[2]); continue }
    const ad = /^ADD(\d+)([A-Z]+),?([\d.X\-]*)/.exec(s)
    if (ad) {
      const nums = ad[3].split('X').map(Number).filter((n) => !Number.isNaN(n))
      if (ad[2] === 'C') aps.set(ad[1], { kind: 'C', d: nums[0] ?? 0.1 })
      else if (ad[2] === 'R') aps.set(ad[1], { kind: 'R', w: nums[0], h: nums[1] ?? nums[0], r: 0 })
      else if (ad[2] === 'ROUNDRECT' && nums.length >= 9) {
        // The fab macro describes a radius followed by four signed corner centres.
        const [r, x1, y1, x2, y2, x3, y3, x4, y4] = nums
        const w = Math.max(x1,x2,x3,x4) - Math.min(x1,x2,x3,x4) + 2 * r
        const h = Math.max(y1,y2,y3,y4) - Math.min(y1,y2,y3,y4) + 2 * r
        aps.set(ad[1], { kind: 'R', w, h, r })
      } else if (ad[2] === 'O' || /PILL/.test(ad[2])) {
        const w = nums[0], h = nums[1] ?? nums[0]
        aps.set(ad[1], { kind: 'R', w, h, r: Math.min(w, h) / 2 })
      } else aps.set(ad[1], { kind: 'R', w: nums[0] ?? 0.5, h: nums[1] ?? nums[0] ?? 0.5, r: 0.1 })
      continue
    }
    const sel = /^(?:G54)?D(\d{2,})$/.exec(s)
    if (sel && Number(sel[1]) >= 10) { cur = aps.get(sel[1]) ?? null; continue }
    const op = /^(?:X(-?\d+))?(?:Y(-?\d+))?D0?([123])$/.exec(s)
    if (op) {
      const nx = op[1] !== undefined ? Number(op[1]) / scale : x
      const ny = op[2] !== undefined ? Number(op[2]) / scale : y
      if (op[3] === '1' && cur) prims.push({ t: 'line', x1: x, y1: y, x2: nx, y2: ny, w: cur.kind === 'C' ? cur.d : Math.min(cur.w, cur.h) })
      else if (op[3] === '3' && cur) prims.push({ t: 'flash', x: nx, y: ny, ap: cur })
      x = nx; y = ny
    }
  }
  return { prims, negative }
}
