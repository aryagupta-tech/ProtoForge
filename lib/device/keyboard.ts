/**
 * Keyboard layouts on the standard 19.05 mm key pitch (1u). Used by the part assembly (matrix
 * wiring), the board placement, the case (switch plate and stabilizer cutouts) and the firmware
 * (keymap). Keys come out in serpentine order (row 1 left to right, row 2 right to left, ...)
 * so the per-key LED chain stays short; `row` and `col` are the electrical matrix position.
 */
export const U = 19.05

export interface KeyPos {
  /** centre, in u, from the top-left of the key area (y grows down, towards the typist) */
  x: number
  y: number
  w: number
  row: number
  col: number
  label: string
  /** Arduino Keyboard.press() argument: a char literal or a KEY_* constant */
  code: string
}

export interface KeyLayout { name: string; keys: KeyPos[]; rows: number; cols: number; width_u: number; height_u: number }

/** More keys than this and the switches share pins through a diode matrix. */
export const DIRECT_KEYS_MAX = 16

type Row = [label: string, code: string, w?: number][]
const ch = (s: string): Row => [...s].map((c) => [c.toUpperCase(), c === "'" ? "'\\''" : c === '\\' ? "'\\\\'" : `'${c}'`])
const k = (label: string, code: string, w = 1): Row[number] => [label, code, w]

const ANSI60: Row[] = [
  [k('Esc', 'KEY_ESC'), ...ch('1234567890-='), k('Backspace', 'KEY_BACKSPACE', 2)],
  [k('Tab', 'KEY_TAB', 1.5), ...ch('qwertyuiop[]'), k('\\', "'\\\\'", 1.5)],
  [k('Caps', 'KEY_CAPS_LOCK', 1.75), ...ch("asdfghjkl;'"), k('Enter', 'KEY_RETURN', 2.25)],
  [k('Shift', 'KEY_LEFT_SHIFT', 2.25), ...ch('zxcvbnm,./'), k('Shift', 'KEY_RIGHT_SHIFT', 2.75)],
]
const BOTTOM_MODS: Row = [k('Ctrl', 'KEY_LEFT_CTRL'), k('Win', 'KEY_LEFT_GUI'), k('Alt', 'KEY_LEFT_ALT'), k('Alt', 'KEY_RIGHT_ALT'), k('Win', 'KEY_RIGHT_GUI'), k('Menu', 'KEY_RIGHT_GUI'), k('Ctrl', 'KEY_RIGHT_CTRL'), k('Fn', 'KEY_RIGHT_ALT')]

const PLANCK: Row[] = [
  [k('Tab', 'KEY_TAB'), ...ch('qwertyuiop'), k('Bksp', 'KEY_BACKSPACE')],
  [k('Esc', 'KEY_ESC'), ...ch("asdfghjkl;'")],
  [k('Shift', 'KEY_LEFT_SHIFT'), ...ch('zxcvbnm,./'), k('Enter', 'KEY_RETURN')],
  [k('Ctrl', 'KEY_LEFT_CTRL'), k('Alt', 'KEY_LEFT_ALT'), k('Win', 'KEY_LEFT_GUI'), k('Del', 'KEY_DELETE'), k('Lower', 'KEY_LEFT_ALT'), k('Space', "' '"), k('Space', "' '"), k('Raise', 'KEY_RIGHT_ALT'), k('Left', 'KEY_LEFT_ARROW'), k('Down', 'KEY_DOWN_ARROW'), k('Up', 'KEY_UP_ARROW'), k('Right', 'KEY_RIGHT_ARROW')],
]
const NUMPAD = ['7', '8', '9', '4', '5', '6', '1', '2', '3', '0', '.', '+', '-', '*', '/', '=']
const FILL = '123456789abcdefghijklmnopqrstuvwxyz'

function rowsToKeys(rows: Row[]): KeyPos[] {
  const out: KeyPos[] = []
  rows.forEach((row, r) => {
    let x = 0
    row.forEach(([label, code, w = 1], c) => {
      out.push({ x: x + w / 2, y: r + 0.5, w, row: r, col: c, label, code })
      x += w
    })
  })
  return out
}

function grid(n: number, cols: number, legend: (i: number) => [string, string]): Row[] {
  const rows: Row[] = []
  for (let i = 0; i < n; i++) {
    if (i % cols === 0) rows.push([])
    const [l, c] = legend(i)
    rows.at(-1)!.push([l, c, 1])
  }
  return rows
}

const fill = (i: number): [string, string] => { const c = FILL[i % FILL.length]; return [c.toUpperCase(), `'${c}'`] }

export function keyLayout(n: number): KeyLayout {
  n = Math.max(1, Math.round(n))
  let name: string
  let rows: Row[]
  if (n >= 58 && n <= 62) {
    // 60% ANSI: four fixed rows (53 keys), the bottom row holds the rest with the space bar filling 15u.
    const mods = n - 54
    const bottom: Row = BOTTOM_MODS.slice(0, mods).map(([l, c]) => [l, c, 1.25])
    const left = Math.ceil(mods / 2)
    bottom.splice(left, 0, ['Space', "' '", 15 - mods * 1.25])
    rows = [...ANSI60, bottom]
    name = '60% ANSI'
  } else if (n === 48) {
    rows = PLANCK
    name = '40% ortholinear (12 x 4)'
  } else if (n <= 20) {
    const cols = n <= 3 ? n : n === 4 ? 2 : n <= 6 ? 3 : n <= 8 ? 4 : n === 9 || n === 12 ? 3 : n <= 16 ? 4 : 5
    rows = grid(n, cols, n === 9 || n === 12 ? (i) => { const c = NUMPAD[i]; return [c, `'${c}'`] } : fill)
    name = `${cols} x ${Math.ceil(n / cols)} macropad`
  } else {
    const cols = n <= 24 ? 6 : n <= 40 ? 10 : n <= 60 ? 12 : 15
    rows = grid(n, cols, fill)
    name = `${cols}-column ortholinear`
  }
  const keys = rowsToKeys(rows)
  const width_u = Math.max(...keys.map((q) => q.x + q.w / 2))
  // Centre short rows (an ortholinear or macropad's last row).
  for (const r of new Set(keys.map((q) => q.row))) {
    const inRow = keys.filter((q) => q.row === r)
    const rw = Math.max(...inRow.map((q) => q.x + q.w / 2))
    if (rw < width_u - 0.01 && !name.startsWith('60%')) for (const q of inRow) q.x += (width_u - rw) / 2
  }
  // Serpentine order for the LED chain.
  const ordered = [...new Set(keys.map((q) => q.row))].flatMap((r) => {
    const inRow = keys.filter((q) => q.row === r).sort((a, b) => a.x - b.x)
    return r % 2 ? inRow.reverse() : inRow
  })
  const rowsN = Math.max(...keys.map((q) => q.row)) + 1
  const colsN = Math.max(...keys.map((q) => q.col)) + 1
  return { name, keys: ordered, rows: rowsN, cols: colsN, width_u, height_u: rowsN }
}

/** GPIO pins the keys need: one each, or rows + columns once they share a matrix. */
export function keyPins(n: number) {
  if (n <= DIRECT_KEYS_MAX) return n
  const l = keyLayout(n)
  return l.rows + l.cols
}

/** Plate-mount stabilizer offsets (mm from the key centre) for long keys. */
export function stabOffset(w: number): number | null {
  if (w < 2) return null
  if (w >= 6) return 50
  return 11.938
}
