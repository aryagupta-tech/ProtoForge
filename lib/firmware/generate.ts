/**
 * Template firmware. Structure comes from this template; pins from the netlist's pin map;
 * libraries, init code and sensor reads from the catalog; thresholds from the spec.
 * Nothing here is free-form LLM code.
 *
 * Behaviour:
 * - Fast path, every loop: buttons and encoders (debounced), HID sensors (mouse tracking,
 *   thumbsticks), IR and card readers, and the USB / Bluetooth HID reports.
 * - Every SAMPLE_INTERVAL_MS: read the other sensors, show and print the readings, log them,
 *   and evaluate an alarm from the spec's thresholds. The alarm drives whatever outputs exist
 *   (buzzer, speaker, LED, relay, servo, RGB LEDs, vibration, motors). Motion gates the alarm.
 * - On battery (ESP32), light sleep between samples; buttons wake it early.
 */
import { keyLayout } from '@/lib/device/keyboard'
import { getPart } from '@/lib/catalog'
import type { Netlist, Part, Spec } from '@/lib/schemas'

export const SKETCH = 'ProtoForge'
export const FQBN = 'esp32:esp32:esp32c3:CDCOnBoot=cdc'

const C = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]+/g, '_')
const q = (s: string) => s.replace(/\\/g, '').replace(/"/g, "'")

/** Which spec parameter keys refer to which reading. */
const READING_KEYS: Record<string, RegExp> = {
  temperatureC: /temp/i, humidityRH: /humid|\brh\b/i, co2ppm: /co2/i, pressureHPa: /press/i,
  lightLux: /light|lux|dark|bright/i, distanceMM: /dist|range|proxim/i, accelG: /accel|tilt|shock|impact|vibrat/i,
  soilPercent: /soil|moist/i, heartBPM: /heart|pulse|bpm/i, soundLevel: /sound|noise|loud|clap/i,
  weightG: /weight|mass|load/i, speedKmh: /speed/i,
}
const BELOW = /min|below|under|low|dry|dark|less/i
/** Parts read every loop rather than every sample interval. */
const FAST_TAGS = ['track_surface', 'joystick_input', 'ir_receive', 'sense_heart_rate', 'rfid_read', 'sense_location', 'sense_touch']

function splitSnippet(snippet: string): { globals: string; setup: string } {
  const [g, s = ''] = snippet.split(/\/\/ in setup\(\):\n?/)
  return { globals: g.trim(), setup: s.trim() }
}

function toReadingUnit(reading: string, value: number, unit: string) {
  if (reading === 'distanceMM') return /^cm$/i.test(unit) ? value * 10 : /^m$/i.test(unit) ? value * 1000 : value
  if (reading === 'temperatureC' && /f/i.test(unit) && !/c/i.test(unit)) return ((value - 32) * 5) / 9
  if (reading === 'weightG') return /^kg$/i.test(unit) ? value * 1000 : value
  return value
}

export interface AlarmRule { reading: string; op: '<' | '>'; constant: string; value: number; source: string }

export function alarmRules(spec: Spec, readings: string[]): AlarmRule[] {
  const rules: AlarmRule[] = []
  for (const p of spec.parameters) {
    // Margins, hysteresis and timing settings are not thresholds.
    if (/interval|period|duration|timeout|count|brightness|delay|(?:^|_)hold(?:_|$)|hyster|margin|offset|delta|repeat|band|step|calib|dpi|cpi|rate_hz|polling/i.test(p.key)) continue
    const reading = readings.find((r) => READING_KEYS[r]?.test(p.key))
    if (!reading) continue
    // Distances alarm when something comes closer, unless the setting says otherwise.
    const below = reading === 'distanceMM' ? !/max|above|over|far|beyond/i.test(p.key) : BELOW.test(p.key)
    rules.push({ reading, op: below ? '<' : '>', constant: C(p.key), value: toReadingUnit(reading, p.value, p.unit), source: p.key })
  }
  return rules
}

/** Arduino pin number for an MCU pin name: GPIO12 -> 12; nRF52 P1.04 -> 36. */
export function pinNumber(name: string): number {
  const m = /^P(\d)\.(\d+)$/.exec(name)
  if (m) return Number(m[1]) * 32 + Number(m[2])
  return Number(name.replace(/^GPIO/, ''))
}

type Family = 'esp32' | 'esp32s3' | 'rp2040' | 'nrf52'
const BUS_MACROS: Record<'esp' | 'rp2040' | 'nrf52', string[]> = {
  esp: [
    '#define I2C_BEGIN(sda, scl) Wire.begin(sda, scl)',
    '#define SPI_BEGIN(sck, miso, mosi) SPI.begin(sck, miso, mosi)',
    '#define UART_BEGIN(port, baud, rx, tx) port.begin(baud, SERIAL_8N1, rx, tx)',
  ],
  rp2040: [
    '#define I2C_BEGIN(sda, scl) do { Wire.setSDA(sda); Wire.setSCL(scl); Wire.begin(); } while (0)',
    '#define SPI_BEGIN(sck, miso, mosi) do { SPI.setSCK(sck); SPI.setRX(miso); SPI.setTX(mosi); SPI.begin(); } while (0)',
    '#define UART_BEGIN(port, baud, rx, tx) do { port.setRX(rx); port.setTX(tx); port.begin(baud); } while (0)',
  ],
  nrf52: [
    '#define I2C_BEGIN(sda, scl) do { Wire.setPins(sda, scl); Wire.begin(); } while (0)',
    '#define SPI_BEGIN(sck, miso, mosi) do { SPI.setPins(miso, sck, mosi); SPI.begin(); } while (0)',
    '#define UART_BEGIN(port, baud, rx, tx) do { port.setPins(rx, tx); port.begin(baud); } while (0)',
  ],
}

/** Bluefruit's keyPress() takes characters: the special keys it can send. */
const BLE_KEY: Record<string, string> = { KEY_BACKSPACE: "'\\b'", KEY_TAB: "'\\t'", KEY_RETURN: "'\\n'", KEY_ESC: "27" }

export type HidKind = 'mouse' | 'keyboard' | 'gamepad'

export interface FirmwareSim {
  readings: { name: string; label: string; unit: string; type: 'float' | 'int' | 'bool' }[]
  rules: AlarmRule[]
  motion_gated: boolean
  buttons: string[]
  /** Key legends for a keyboard's switches (null for other buttons). */
  labels?: (string | null)[]
  encoders: string[]
  outputs: string[]
  display: 'oled' | 'tft' | null
  hid: HidKind | null
  hid_transport: 'usb' | 'ble' | null
  interval_ms: number
}

export interface PowerProfile { sleeps: boolean; cycle_ms: number; awake_ms: number; sleep_uA: number; note: string }

export function generateFirmware(spec: Spec, net: Netlist) {
  const catalogIds = [...new Set(net.components.map((c) => c.catalog_id))]
  const parts: Part[] = catalogIds.map((id) => getPart(id))
  const has = (id: string) => catalogIds.includes(id)
  const count = (id: string) => net.components.filter((c) => c.catalog_id === id).length
  const mcu = parts.find((p) => p.category === 'mcu')
  const tool = mcu?.toolchain ?? { fqbn: FQBN, pio_board: 'esp32-c3-devkitm-1', pio_platform: 'espressif32', family: 'esp32' as Family, sleep_uA: 130 }
  const family = tool.family as Family
  const esp = family === 'esp32' || family === 'esp32s3'
  const signal = (name: string) => net.pin_map.find((p) => p.signal === name)
  const signalsLike = (re: RegExp) => net.pin_map.filter((p) => re.test(p.signal)).map((p) => p.signal)

  // ---- libraries (core-bundled ones are not installed) ----
  type Lib = NonNullable<Part['arduino_library']>
  const libFor = (p: Part): Lib | null => {
    const l = p.arduino_library
    if (!l) return null
    if (l.name === 'ESP32Servo' && !esp) return { name: 'Servo (core)', version: 'core', include: '#include <Servo.h>', init_snippet: l.init_snippet }
    return l
  }
  const libParts = parts.filter((p) => libFor(p))
  const seenLib = new Set<string>()
  const libs: Lib[] = []
  for (const p of libParts) { const l = libFor(p)!; if (!seenLib.has(l.name)) { seenLib.add(l.name); libs.push(l) } }
  const installable = libs.filter((l) => l.version !== 'core' && !(l.name === 'SD' && (esp || family === 'rp2040')))

  // ---- what this device has ----
  const hidFn = spec.functions.find((f) => f.id.startsWith('hid_'))?.id
  const hid: HidKind | null = hidFn ? (hidFn.slice(4) as HidKind) : null
  const hidTransport = hid ? (family === 'nrf52' ? 'ble' : family === 'esp32s3' || family === 'rp2040' ? 'usb' : null) : null
  const sensors = parts.filter((p) => p.firmware)
  const fastSensors = sensors.filter((p) => p.capability_tags.some((t) => FAST_TAGS.includes(t)))
  const slowSensors = sensors.filter((p) => !fastSensors.includes(p))
  const readingDefs = new Map<string, NonNullable<Part['firmware']>['readings'][number]>()
  for (const p of sensors) for (const r of p.firmware!.readings) if (!readingDefs.has(r.name)) readingDefs.set(r.name, r)
  const encoders = signalsLike(/^(WHEEL|KNOB)(_\d+)?$/).filter((s) => signal(`${s}_B`))
  for (const e of encoders) readingDefs.set(`${C(e).toLowerCase()}Pos`, { name: `${C(e).toLowerCase()}Pos`, label: e.startsWith('WHEEL') ? 'Wheel' : 'Knob', unit: '', type: 'int' })
  const readings = [...readingDefs.values()].filter((r) => !['moveX', 'moveY'].includes(r.name))
  const RANK: Record<string, number> = { CLICK: 0, SIDE: 1, KEY: 2, BUTTON: 3, KNOB: 4 }
  const btnOrder = (x: string) => (RANK[x.split('_')[0]] ?? 5) * 1000 + (Number(/_(\d+)/.exec(x)?.[1] ?? 0))
  const keyCount = net.components.filter((c) => !c.parent && parts.find((p) => p.id === c.catalog_id)?.capability_tags.includes('key_switch')).length
  const rowsSig = signalsLike(/^ROW_\d+$/).sort((a, b) => btnOrder(a) - btnOrder(b))
  const colsSig = signalsLike(/^COL_\d+$/).sort((a, b) => btnOrder(a) - btnOrder(b))
  const matrixN = rowsSig.length && colsSig.length ? keyCount : 0
  const layout = keyCount ? keyLayout(keyCount) : null
  // Matrix keys are virtual buttons first (KEY_1..n), then the directly wired ones.
  const buttons = [
    ...Array.from({ length: matrixN }, (_, i) => `KEY_${i + 1}`),
    ...signalsLike(/^(BUTTON|CLICK|KEY|SIDE)(_\d+)?$|^(KNOB)(_\d+)?_SW$/).sort((a, b) => btnOrder(a) - btnOrder(b)),
  ]
  const hasI2c = !!signal('I2C_SDA')
  const hasSpi = !!signal('SPI_SCK')
  const motion = readingDefs.has('motionDetected')
  const rules = alarmRules(spec, [...readingDefs.keys()])
  const fastRead = sensors.some((p) => p.capability_tags.includes('sense_heart_rate'))
  const interval = spec.parameters.find((p) => /interval|period/i.test(p.key) && !/poll/i.test(p.key))
  const intervalMs = interval ? Math.round(interval.value * (/ms/i.test(interval.unit) ? 1 : /min/i.test(interval.unit) ? 60000 : 1000)) : motion ? 200 : hid ? 1000 : 2000
  const out = {
    buzzer: !!signal('BUZZER'), speaker: !!signal('SPEAKER'), led: !!signal('STATUS_LED'), relay: !!signal('RELAY'), servo: !!signal('SERVO'),
    strip: parts.some((p) => p.capability_tags.includes('led_addressable')) && !!signal('LED_DATA'), vibrate: !!signal('VIBRATE'), motor: !!signal('MOTOR') && !!signal('MOTOR_A2'),
    irTx: !!signal('IR_TX'), sd: !!signal('SD_CS'),
    oled: parts.some((p) => p.capability_tags.includes('display_text')), tft: !!signal('TFT'),
  }
  const white = has('sh1106_oled_13_module') ? 'SH110X_WHITE' : 'SSD1306_WHITE'
  const battery = spec.power.source === 'lipo'
  const sleeps = battery && esp && !hid && !out.strip && !out.servo && !out.motor && intervalMs >= 1000 && !fastSensors.length
  // nRF52 sleeps inside delay() (tickless idle), so a short delay each loop cuts it to microamps between events.
  const idleDelay = family === 'nrf52' ? (hid ? 2 : 20) : 0
  const cpi = spec.parameters.find((p) => /dpi|cpi/i.test(p.key))

  // ---- config.h ----
  const config = [
    '// Generated by ProtoForge from the netlist pin map and the spec. Pins match the PCB; tune the settings freely.',
    '#pragma once',
    '',
    ...net.pin_map.map((p) => `#define PIN_${C(p.signal)} ${pinNumber(p.mcu_pin)}  // ${p.mcu_pin}: ${p.rationale.replace(/\n/g, ' ')}`),
    '',
    ...spec.parameters.map((p) => {
      const rule = rules.find((r) => r.source === p.key)
      const v = rule ? rule.value : p.value
      return `#define ${C(p.key)} ${+v.toFixed(3)}  // ${rule && rule.value !== p.value ? `converted from ${p.value} ${p.unit}` : p.unit}: ${p.rationale.replace(/\n/g, ' ')}`
    }),
    `#define SAMPLE_INTERVAL_MS ${fastRead ? 20 : intervalMs}`,
    '#define DEBOUNCE_MS 5',
    ...(out.strip ? [`#define LED_COUNT ${net.components.filter((c) => parts.find((p) => p.id === c.catalog_id)?.capability_tags.includes('led_addressable')).length}`] : []),
    ...(has('soil_probe_conn') ? ['#define SOIL_DRY_RAW 3000  // calibrate: analogRead with the probe in air', '#define SOIL_WET_RAW 1200  // calibrate: analogRead with the probe in water'] : []),
    ...(has('hx711_module') ? ['#define SCALE_CALIBRATION 420.0f  // calibrate: raw units per gram with a known weight'] : []),
    ...(out.servo ? ['#define SERVO_IDLE_DEG 0', '#define SERVO_ACTIVE_DEG 90'] : []),
    ...(out.motor ? ['#define MOTOR_SPEED 200  // 0-255 PWM duty when driving'] : []),
    ...(out.vibrate ? ['#define VIBRATE_STRENGTH 180  // 0-255'] : []),
    ...(has('pmw3360_module') ? [`#define MOUSE_CPI ${cpi ? Math.round(cpi.value) : 1600}  // sensor resolution, counts per inch (100-12000)`] : []),
    ...(encoders.length ? ['#define ENCODER_STEPS_PER_DETENT 4  // set to 2 if one click moves two steps'] : []),
    ...(out.irTx ? [`static const uint8_t IR_ADDRESS = 0x04;  // NEC device address: edit to match your TV or AC`, `static const uint8_t IR_COMMANDS[] = { ${buttons.map((_, i) => `0x${(0x08 + i * 2).toString(16).padStart(2, '0')}`).join(', ') || '0x08'} };  // one command per button: learn them with an IR receiver`] : []),
    ...(hid === 'keyboard' ? [
      `// ${layout ? `${layout.name} layout. ` : ''}Key sent by each switch, in board order: edit freely.`,
      `static const uint8_t KEYMAP[] = { ${(layout ? layout.keys.map((k) => hidTransport === 'ble' && k.code.startsWith('KEY_') ? BLE_KEY[k.code] ?? "' '" : k.code) : buttons.filter((b) => !b.endsWith('_SW')).map((_, i) => `'${'123456789abcdefghijklmnopqrstuvwxyz'[i % 35]}'`)).join(', ') || "'a'"} };`,
    ] : []),
    ...(matrixN ? [
      `#define MATRIX_ROWS ${rowsSig.length}`, `#define MATRIX_COLS ${colsSig.length}`, `#define MATRIX_KEYS ${matrixN}`,
      `static const uint8_t KEY_ROW[MATRIX_KEYS] = { ${layout!.keys.map((k) => k.row).join(', ')} };`,
      `static const uint8_t KEY_COL[MATRIX_KEYS] = { ${layout!.keys.map((k) => k.col).join(', ')} };`,
    ] : []),
    `#define SLEEP_BETWEEN_SAMPLES ${sleeps ? 1 : 0}  // ${sleeps ? 'light sleep between samples on battery; set 0 while debugging over USB' : 'not used: this device must stay awake'}`,
    '#define SERIAL_BAUD 115200',
    '',
  ].join('\n')

  // ---- sketch ----
  const globals: string[] = []
  const setup: string[] = []
  for (const p of libParts) {
    const s = splitSnippet(libFor(p)!.init_snippet)
    if (s.globals) globals.push(`// ${p.mpn}`, s.globals)
    if (s.setup) setup.push(`  // ${p.mpn}`, ...s.setup.split('\n').map((l) => `  ${l}`))
  }
  const decl = readings.map((r) => r.type === 'bool' ? `bool ${r.name} = false;` : r.type === 'int' ? `int32_t ${r.name} = 0;` : `float ${r.name} = NAN;`)
  if (has('soil_probe_conn')) decl.push('int32_t soilRaw = 0;')
  if (has('pmw3360_module')) decl.push('int32_t moveX = 0, moveY = 0;')

  // HID objects
  const hidInclude: string[] = []
  const hidGlobals: string[] = []
  const hidSetup: string[] = []
  if (hid && hidTransport === 'usb' && family === 'esp32s3') {
    const cls = { mouse: 'USBHIDMouse', keyboard: 'USBHIDKeyboard', gamepad: 'USBHIDGamepad' }[hid]
    const obj = { mouse: 'Mouse', keyboard: 'Keyboard', gamepad: 'Gamepad' }[hid]
    hidInclude.push('#include "USB.h"', `#include "${cls}.h"`)
    hidGlobals.push(`${cls} ${obj};`)
    hidSetup.push(`  ${obj}.begin();`, '  USB.begin();')
  } else if (hid && hidTransport === 'usb' && family === 'rp2040') {
    hidInclude.push(`#include <${{ mouse: 'Mouse', keyboard: 'Keyboard', gamepad: 'Joystick' }[hid]}.h>`)
    hidSetup.push(`  ${{ mouse: 'Mouse', keyboard: 'Keyboard', gamepad: 'Joystick' }[hid]}.begin();`)
  } else if (hid && hidTransport === 'ble') {
    const appearance = { mouse: 'BLE_APPEARANCE_HID_MOUSE', keyboard: 'BLE_APPEARANCE_HID_KEYBOARD', gamepad: 'BLE_APPEARANCE_HID_GAMEPAD' }[hid]
    hidInclude.push('#include <bluefruit.h>')
    hidGlobals.push('BLEDis bledis;', hid === 'gamepad' ? 'BLEHidGamepad blegamepad;\nhid_gamepad_report_t gp;' : 'BLEHidAdafruit blehid;')
    hidSetup.push(
      '  Bluefruit.begin();', '  Bluefruit.setTxPower(4);', `  Bluefruit.setName("${q(spec.name).slice(0, 20)}");`,
      '  bledis.setManufacturer("ProtoForge");', `  bledis.setModel("${q(spec.name).slice(0, 20)}");`, '  bledis.begin();',
      hid === 'gamepad' ? '  blegamepad.begin();' : '  blehid.begin();',
      '  Bluefruit.Advertising.addFlags(BLE_GAP_ADV_FLAGS_LE_ONLY_GENERAL_DISC_MODE);', '  Bluefruit.Advertising.addTxPower();',
      `  Bluefruit.Advertising.addAppearance(${appearance});`, `  Bluefruit.Advertising.addService(${hid === 'gamepad' ? 'blegamepad' : 'blehid'});`,
      '  Bluefruit.Advertising.addName();', '  Bluefruit.Advertising.restartOnDisconnect(true);', '  Bluefruit.Advertising.setInterval(32, 244);',
      '  Bluefruit.Advertising.setFastTimeout(30);', '  Bluefruit.Advertising.start(0);',
    )
  }

  // Buttons: debounced state, edges reported as pressed/released.
  const B = buttons.map((b, i) => ({ sig: b, pin: i < matrixN ? null : `PIN_${C(b)}` }))
  const direct = B.filter((b): b is { sig: string; pin: string } => !!b.pin)
  const btnGlobals = B.length ? [
    ...(direct.length ? [`const uint8_t BUTTON_PINS[${direct.length}] = { ${direct.map((b) => b.pin).join(', ')} };`] : []),
    `bool buttonDown[${B.length}] = {};`,
    `uint32_t buttonChanged[${B.length}] = {};`,
    ...(matrixN ? [
      '',
      `const uint8_t ROW_PINS[MATRIX_ROWS] = { ${rowsSig.map((r) => `PIN_${r}`).join(', ')} };`,
      `const uint8_t COL_PINS[MATRIX_COLS] = { ${colsSig.map((c) => `PIN_${c}`).join(', ')} };`,
      'uint32_t matrixCols[MATRIX_ROWS] = {};',
      '// Column-to-row diodes: drive one row low at a time and read which columns follow it.',
      'void scanMatrix() {',
      '  for (uint8_t r = 0; r < MATRIX_ROWS; r++) {',
      '    digitalWrite(ROW_PINS[r], LOW);',
      '    delayMicroseconds(5);',
      '    uint32_t bits = 0;',
      '    for (uint8_t c = 0; c < MATRIX_COLS; c++) if (digitalRead(COL_PINS[c]) == LOW) bits |= (1UL << c);',
      '    digitalWrite(ROW_PINS[r], HIGH);',
      '    matrixCols[r] = bits;',
      '  }',
      '}',
    ] : []),
    '',
    '// Returns +1 on press, -1 on release, 0 otherwise (debounced).',
    'int8_t buttonEdge(uint8_t i) {',
    matrixN
      ? `  bool down = i < MATRIX_KEYS ? ((matrixCols[KEY_ROW[i]] >> KEY_COL[i]) & 1)${direct.length ? ' : digitalRead(BUTTON_PINS[i - MATRIX_KEYS]) == LOW' : ' : false'};`
      : '  bool down = digitalRead(BUTTON_PINS[i]) == LOW;',
    '  if (down == buttonDown[i] || millis() - buttonChanged[i] < DEBOUNCE_MS) return 0;',
    '  buttonDown[i] = down; buttonChanged[i] = millis();',
    '  return down ? 1 : -1;',
    '}',
  ] : []
  const encGlobals = encoders.length ? [
    `uint8_t encState[${encoders.length}] = {};`,
    `int32_t encSteps[${encoders.length}] = {};`,
    '// Quadrature decoder: call every loop; returns whole detents turned since the last call.',
    'int32_t encoderDetents(uint8_t i, uint8_t a, uint8_t b) {',
    '  static const int8_t T[16] = { 0, -1, 1, 0, 1, 0, 0, -1, -1, 0, 0, 1, 0, 1, -1, 0 };',
    '  encState[i] = ((encState[i] << 2) | (digitalRead(a) << 1) | digitalRead(b)) & 0x0F;',
    '  encSteps[i] += T[encState[i]];',
    '  int32_t d = encSteps[i] / ENCODER_STEPS_PER_DETENT;',
    '  encSteps[i] -= d * ENCODER_STEPS_PER_DETENT;',
    '  return d;',
    '}',
  ] : []

  const alarmExpr = (() => {
    const conds = rules.map((r) => `(${r.reading} ${r.op} ${r.constant})`)
    if (motion) return conds.length ? `motionDetected && ${conds.join(' && ')}` : 'motionDetected'
    return conds.length ? conds.join(' || ') : 'false'
  })()
  const fmt = (r: (typeof readings)[number]) => (r.type === 'float' ? (r.name === 'latitude' || r.name === 'longitude' ? '%.5f' : '%.1f') : r.type === 'int' ? '%ld' : '%s')
  const val = (r: (typeof readings)[number]) => (r.type === 'bool' ? `(${r.name} ? "yes" : "no")` : r.type === 'int' ? `(long)${r.name}` : r.name)

  // ---- loop: fast path ----
  const fast: string[] = []
  for (const p of fastSensors) fast.push(`  // ${p.mpn}`, ...p.firmware!.read.split('\n').map((l) => `  ${l}`))
  encoders.forEach((e, i) => fast.push(`  ${C(e).toLowerCase()}Pos += encoderDetents(${i}, PIN_${C(e)}, PIN_${C(e)}_B);`))
  const wheel = encoders.find((e) => e.startsWith('WHEEL')) ?? encoders[0]
  const wheelVar = wheel ? `${C(wheel).toLowerCase()}Pos` : null

  if (B.length) {
    if (matrixN) fast.push('  scanMatrix();')
    fast.push(`  for (uint8_t i = 0; i < ${B.length}; i++) {`, '    int8_t e = buttonEdge(i);', '    if (!e) continue;')
    fast.push(`    Serial.printf("button %u %s\\n", i + 1, e > 0 ? "pressed" : "released");`)
    if (hid === 'mouse') {
      if (family === 'esp32s3') fast.push('    static const uint8_t MB[] = { 0x01, 0x02, 0x04, 0x08, 0x10 };  // left, right, middle, back, forward', '    if (i < 5) { if (e > 0) Mouse.press(MB[i]); else Mouse.release(MB[i]); }')
      else if (family === 'rp2040') fast.push('    static const uint8_t MB[] = { MOUSE_LEFT, MOUSE_RIGHT, MOUSE_MIDDLE, 0x08, 0x10 };  // left, right, middle, back, forward', '    if (i < 5) { if (e > 0) Mouse.press(MB[i]); else Mouse.release(MB[i]); }')
      else if (hidTransport === 'ble') fast.push('    static uint8_t held = 0;', '    static const uint8_t MB[] = { MOUSE_BUTTON_LEFT, MOUSE_BUTTON_RIGHT, MOUSE_BUTTON_MIDDLE, 0x08, 0x10 };', '    if (i < 5) { if (e > 0) held |= MB[i]; else held &= ~MB[i]; if (held) blehid.mouseButtonPress(held); else blehid.mouseButtonRelease(); }')
    } else if (hid === 'keyboard') {
      if (hidTransport === 'usb') fast.push('    if (i < sizeof(KEYMAP)) { if (e > 0) Keyboard.press(KEYMAP[i]); else Keyboard.release(KEYMAP[i]); }')
      else if (hidTransport === 'ble') fast.push('    if (i < sizeof(KEYMAP)) { if (e > 0) blehid.keyPress(KEYMAP[i]); else blehid.keyRelease(); }')
    } else if (hid === 'gamepad') {
      if (family === 'esp32s3') fast.push('    if (e > 0) Gamepad.pressButton(i); else Gamepad.releaseButton(i);')
      else if (family === 'rp2040') fast.push('    Joystick.button(i + 1, e > 0);')
      else if (hidTransport === 'ble') fast.push('    if (e > 0) gp.buttons |= (1UL << i); else gp.buttons &= ~(1UL << i);', '    blegamepad.report(&gp);')
    } else {
      fast.push('    if (e < 0) continue;', '    lastPress = millis();')
      if (out.strip) fast.push('    pixels.setPixelColor(i % LED_COUNT, pixels.Color(255, 60, 0)); pixels.show();')
      if (out.buzzer) fast.push('    tone(PIN_BUZZER, 2700, 30);')
      if (out.speaker) fast.push('    tone(PIN_SPEAKER, 880 + 110 * i, 60);')
      if (out.irTx) fast.push(`    IrSender.sendNEC(IR_ADDRESS, IR_COMMANDS[i % sizeof(IR_COMMANDS)], 0);`, '    Serial.printf("sent IR command 0x%02X\\n", IR_COMMANDS[i % sizeof(IR_COMMANDS)]);')
      if (out.vibrate) fast.push('    analogWrite(PIN_VIBRATE, VIBRATE_STRENGTH); vibrateUntil = millis() + 60;')
    }
    fast.push('  }')
  }
  // HID movement reports
  if (hid === 'mouse') {
    const mx = has('pmw3360_module') ? 'moveX' : '0', my = has('pmw3360_module') ? 'moveY' : '0'
    const wheelDelta = wheelVar ? `(int8_t)constrain(${wheelVar}, -127, 127)` : '0'
    fast.push(`  if (${has('pmw3360_module') ? 'moveX || moveY' : 'false'}${wheelVar ? ` || ${wheelVar}` : ''}) {`)
    const dx = `(int8_t)constrain(${mx}, -127, 127)`, dy = `(int8_t)constrain(${my}, -127, 127)`
    if (hidTransport === 'usb') fast.push(`    Mouse.move(${dx}, ${dy}, ${wheelDelta});`)
    else if (hidTransport === 'ble') fast.push(`    blehid.mouseMove(${dx}, ${dy});`, ...(wheelVar ? [`    if (${wheelVar}) blehid.mouseScroll(${wheelDelta});`] : []))
    // Report at most 127 counts per axis; the rest carries over to the next report.
    fast.push(`    ${[...(has('pmw3360_module') ? [`moveX -= ${dx};`, `moveY -= ${dy};`] : []), ...(wheelVar ? [`${wheelVar} -= ${wheelDelta};`] : [])].join(' ')}`, '  }')
  } else if (hid === 'keyboard' && wheelVar) {
    if (hidTransport === 'usb') fast.push(`  while (${wheelVar} > 0) { Keyboard.write(KEY_UP_ARROW); ${wheelVar}--; }`, `  while (${wheelVar} < 0) { Keyboard.write(KEY_DOWN_ARROW); ${wheelVar}++; }`)
    else if (hidTransport === 'ble') fast.push(`  while (${wheelVar} > 0) { blehid.keyPress('+'); blehid.keyRelease(); ${wheelVar}--; }`, `  while (${wheelVar} < 0) { blehid.keyPress('-'); blehid.keyRelease(); ${wheelVar}++; }`)
  } else if (hid === 'gamepad' && readingDefs.has('stickX')) {
    if (family === 'esp32s3') fast.push('  Gamepad.leftStick((int8_t)map(stickX, 0, 4095, -127, 127), (int8_t)map(stickY, 0, 4095, -127, 127));')
    else if (family === 'rp2040') fast.push('  Joystick.X(map(stickX, 0, 4095, 0, 1023));', '  Joystick.Y(map(stickY, 0, 4095, 0, 1023));')
    else if (hidTransport === 'ble') fast.push('  gp.x = (int8_t)map(stickX, 0, 4095, -127, 127);', '  gp.y = (int8_t)map(stickY, 0, 4095, -127, 127);', '  static uint32_t lastPad = 0;', '  if (millis() - lastPad > 10) { lastPad = millis(); blegamepad.report(&gp); }')
  }
  if (out.motor && readingDefs.has('stickX')) {
    fast.push(
      '  // Differential drive from the thumbstick: Y is throttle, X is steering.',
      '  int throttle = map(stickY, 0, 4095, -255, 255), steer = map(stickX, 0, 4095, -255, 255);',
      '  if (abs(throttle) < 30) throttle = 0;',
      '  if (abs(steer) < 30) steer = 0;',
      '  setMotor(PIN_MOTOR, PIN_MOTOR_A2, constrain(throttle + steer, -255, 255));',
      '  setMotor(PIN_MOTOR_B1, PIN_MOTOR_B2, constrain(throttle - steer, -255, 255));',
    )
  }
  if (out.vibrate) fast.push('  if (vibrateUntil && millis() > vibrateUntil) { analogWrite(PIN_VIBRATE, 0); vibrateUntil = 0; }')

  // ---- loop: periodic sample ----
  const sample: string[] = [
    '  if (millis() - lastSample >= SAMPLE_INTERVAL_MS) {',
    '    lastSample = millis();',
    ...slowSensors.flatMap((p) => [`    // ${p.mpn}`, ...p.firmware!.read.split('\n').map((l) => `    ${l}`)]),
    `    alarmOn = ${alarmExpr};`,
  ]
  const printable = readings.slice(0, 8)
  const line = printable.length
    ? `Serial.printf("${printable.map((r) => `${r.label}=${fmt(r)}${r.unit}`).join(' ')} alarm=%d\\n", ${printable.map(val).join(', ')}, alarmOn);`
    : 'Serial.printf("alarm=%d\\n", alarmOn);'
  // Fast-sampled sensors print once a second, not every sample.
  if (fastRead) sample.push('    static uint32_t lastPrint = 0;', `    if (millis() - lastPrint > 1000) { lastPrint = millis(); ${line} }`)
  else sample.push(`    ${line}`)
  if (out.sd) sample.push(
    '    if (sdReady) {',
    `      File f = SD.open("/log.csv", ${esp ? 'FILE_APPEND' : 'FILE_WRITE'});`,
    `      if (f) { f.printf("%lu,${printable.map(fmt).join(',')}${printable.length ? ',' : ''}%d\\n", (unsigned long)millis()${printable.length ? ', ' + printable.map(val).join(', ') : ''}, alarmOn); f.close(); }`,
    '    }',
  )
  const shown = readings.filter((r) => !['latitude', 'longitude'].includes(r.name) || readings.length <= 3).slice(0, 5)
  if (out.oled) sample.push(
    '    display.clearDisplay();',
    `    display.setTextColor(${white});`,
    `    display.setTextSize(${shown.length > 2 ? 1 : 2});`,
    '    display.setCursor(0, 0);',
    ...(shown.length ? shown.map((r) => `    display.printf("${r.label} ${fmt(r)} ${r.unit}\\n", ${val(r)});`) : [`    display.println("${q(spec.name).slice(0, 20)}");`]),
    ...(rules.length || motion ? ['    if (alarmOn) display.println("ALERT");'] : []),
    '    display.display();',
  )
  if (out.tft) sample.push(
    '    tft.fillRect(0, 0, 240, 240, alarmOn ? ST77XX_RED : ST77XX_BLACK);',
    '    tft.setTextColor(ST77XX_WHITE);',
    `    tft.setTextSize(${shown.length > 3 ? 2 : 3});`,
    '    tft.setCursor(8, 12);',
    `    tft.println("${q(spec.name).slice(0, 14)}");`,
    ...shown.map((r) => `    tft.printf("${r.label} ${fmt(r)}${r.unit}\\n", ${val(r)});`),
    ...(rules.length || motion ? ['    if (alarmOn) tft.println("ALERT");'] : []),
  )
  sample.push('  }')

  // ---- loop: outputs ----
  const outputs: string[] = [
    ...(out.buzzer ? ['  if (alarmOn && millis() - lastBeep > 2000) { lastBeep = millis(); tone(PIN_BUZZER, 2700, 150); }'] : []),
    ...(out.speaker ? ['  if (alarmOn && millis() - lastBeep > 2000) { lastBeep = millis(); tone(PIN_SPEAKER, 1047, 120); }'] : []),
    ...(out.led ? ['  digitalWrite(PIN_STATUS_LED, alarmOn ? HIGH : LOW);'] : []),
    ...(out.relay ? ['  digitalWrite(PIN_RELAY, alarmOn ? HIGH : LOW);'] : []),
    ...(out.servo ? ['  servo.write(alarmOn ? SERVO_ACTIVE_DEG : SERVO_IDLE_DEG);'] : []),
    ...(out.vibrate && !B.length ? ['  analogWrite(PIN_VIBRATE, alarmOn ? VIBRATE_STRENGTH : 0);'] : []),
    ...(out.motor && !readingDefs.has('stickX') ? [
      `  bool drive = alarmOn${B.length && !hid ? ' || millis() - lastPress < 1000' : ''};`,
      '  setMotor(PIN_MOTOR, PIN_MOTOR_A2, drive ? MOTOR_SPEED : 0);',
      '  setMotor(PIN_MOTOR_B1, PIN_MOTOR_B2, drive ? MOTOR_SPEED : 0);',
    ] : []),
    ...(out.strip && !B.length ? ['  pixels.fill(alarmOn ? pixels.Color(255, 0, 0) : pixels.Color(0, 40, 10));', '  pixels.show();'] : []),
    ...(out.strip && B.length && !hid ? ['  if (millis() - lastPress > 300) { pixels.clear(); pixels.show(); }'] : []),
    ...(out.strip && hid ? ['  static uint32_t lastGlow = 0;', '  if (millis() - lastGlow > 40) { lastGlow = millis(); static uint8_t hue = 0; hue++; pixels.fill(pixels.ColorHSV(hue * 256, 255, 80)); pixels.show(); }'] : []),
  ]
  const sleepCode = sleeps ? [
    '#if SLEEP_BETWEEN_SAMPLES',
    '  // Light sleep until the next sample, or until a button is pressed. RAM and outputs are kept.',
    '  if (!alarmOn) {',
    '    Serial.flush();',
    '    uint32_t spent = millis() - lastSample;',
    '    uint32_t left = spent >= SAMPLE_INTERVAL_MS ? 1 : SAMPLE_INTERVAL_MS - spent;',
    '    esp_sleep_enable_timer_wakeup((uint64_t)left * 1000ULL);',
    ...direct.map((b) => `    gpio_wakeup_enable((gpio_num_t)${b.pin}, GPIO_INTR_LOW_LEVEL);`),
    ...(motion ? ['    gpio_wakeup_enable((gpio_num_t)PIN_MOTION, GPIO_INTR_HIGH_LEVEL);'] : []),
    ...(B.length || motion ? ['    esp_sleep_enable_gpio_wakeup();'] : []),
    '    esp_light_sleep_start();',
    '  }',
    '#endif',
  ] : []

  const helpers: string[] = [
    ...(out.motor ? [
      '// DRV8833: one PWM pin forward, the other backward; 0 coasts.',
      'void setMotor(uint8_t in1, uint8_t in2, int speed) {',
      '  if (speed >= 0) { analogWrite(in1, speed); analogWrite(in2, 0); }',
      '  else { analogWrite(in1, 0); analogWrite(in2, -speed); }',
      '}',
    ] : []),
  ]

  const inputs = [
    ...direct.map((b) => `  pinMode(${b.pin}, INPUT_PULLUP);`),
    ...(matrixN ? ['  for (uint8_t r = 0; r < MATRIX_ROWS; r++) { pinMode(ROW_PINS[r], OUTPUT); digitalWrite(ROW_PINS[r], HIGH); }', '  for (uint8_t c = 0; c < MATRIX_COLS; c++) pinMode(COL_PINS[c], INPUT_PULLUP);'] : []),
    ...encoders.flatMap((e) => [`  pinMode(PIN_${C(e)}, INPUT_PULLUP);`, `  pinMode(PIN_${C(e)}_B, INPUT_PULLUP);`]),
    ...(motion ? ['  pinMode(PIN_MOTION, INPUT);'] : []),
    ...(signal('TOUCH') ? ['  pinMode(PIN_TOUCH, INPUT);'] : []),
    ...(signal('STICK_SW') && !buttons.includes('STICK_SW') ? ['  pinMode(PIN_STICK_SW, INPUT_PULLUP);'] : []),
  ]
  const outputsSetup = [
    ...(out.buzzer ? ['  pinMode(PIN_BUZZER, OUTPUT);'] : []),
    ...(out.speaker ? ['  pinMode(PIN_SPEAKER, OUTPUT);'] : []),
    ...(out.led ? ['  pinMode(PIN_STATUS_LED, OUTPUT);'] : []),
    ...(out.relay ? ['  pinMode(PIN_RELAY, OUTPUT);', '  digitalWrite(PIN_RELAY, LOW);'] : []),
    ...(out.vibrate ? ['  pinMode(PIN_VIBRATE, OUTPUT);', '  analogWrite(PIN_VIBRATE, 0);'] : []),
    ...(out.motor ? ['  for (uint8_t p : { PIN_MOTOR, PIN_MOTOR_A2, PIN_MOTOR_B1, PIN_MOTOR_B2 }) { pinMode(p, OUTPUT); analogWrite(p, 0); }'] : []),
  ]

  const ino = [
    `// ${spec.name}: generated by ProtoForge for ${mcu?.mpn ?? 'the MCU'}.`,
    `// ${spec.summary.replace(/\n/g, ' ')}`,
    `// Alarm: ${alarmExpr === 'false' ? 'none (no threshold in the spec)' : alarmExpr}`,
    ...(hid ? [`// Acts as a ${hidTransport === 'ble' ? 'Bluetooth' : 'USB'} ${hid}.`] : []),
    '#include <Arduino.h>',
    ...(hasI2c ? ['#include <Wire.h>'] : []),
    ...(hasSpi ? ['#include <SPI.h>'] : []),
    ...(sleeps ? ['#include "esp_sleep.h"', '#include "driver/gpio.h"'] : []),
    ...hidInclude,
    ...[...new Set(libs.flatMap((l) => l.include.split('\n')))],
    '#include "config.h"',
    '',
    '// Bus set-up for this chip family',
    ...BUS_MACROS[esp ? 'esp' : family === 'rp2040' ? 'rp2040' : 'nrf52'],
    '',
    ...hidGlobals,
    ...globals,
    '',
    ...decl,
    'bool alarmOn = false;',
    'uint32_t lastSample = 0;',
    ...(B.length && !hid ? ['uint32_t lastPress = 0;'] : []),
    ...(out.buzzer || out.speaker ? ['uint32_t lastBeep = 0;'] : []),
    ...(out.vibrate ? ['uint32_t vibrateUntil = 0;'] : []),
    ...(btnGlobals.length ? ['', ...btnGlobals] : []),
    ...(encGlobals.length ? ['', ...encGlobals] : []),
    ...(helpers.length ? ['', ...helpers] : []),
    '',
    'void setup() {',
    '  Serial.begin(SERIAL_BAUD);',
    ...(hasI2c ? ['  I2C_BEGIN(PIN_I2C_SDA, PIN_I2C_SCL);'] : []),
    ...(hasSpi ? ['  SPI_BEGIN(PIN_SPI_SCK, PIN_SPI_MISO, PIN_SPI_MOSI);'] : []),
    ...inputs,
    ...outputsSetup,
    ...(has('soil_probe_conn') || has('max4466_mic') || readingDefs.has('stickX') ? ['  analogReadResolution(12);'] : []),
    ...setup,
    ...hidSetup,
    `  Serial.println("${q(spec.name)} ready");`,
    '}',
    '',
    'void loop() {',
    ...fast,
    ...sample,
    ...outputs,
    ...sleepCode,
    ...(idleDelay ? [`  delay(${idleDelay});  // the nRF52 sleeps here between events`] : []),
    '}',
    '',
  ].join('\n')

  const pio = [
    `[env:${tool.pio_board}]`,
    `platform = ${tool.pio_platform}`,
    `board = ${tool.pio_board}`,
    ...(family === 'rp2040' ? ['board_build.core = earlephilhower'] : []),
    'framework = arduino',
    'monitor_speed = 115200',
    ...(esp ? ['build_flags = -DARDUINO_USB_CDC_ON_BOOT=1', ...(family === 'esp32s3' ? ['  -DARDUINO_USB_MODE=0'] : [])] : []),
    `src_dir = ${SKETCH}`,
    ...(installable.length ? ['lib_deps =', ...installable.map((l) => `  ${l.name}@${l.version}`)] : []),
    '',
  ].join('\n')

  const sim: FirmwareSim = {
    readings: readings.map((r) => ({ name: r.name, label: r.label, unit: r.unit, type: r.type })), rules, motion_gated: motion,
    buttons, encoders,
    labels: buttons.map((b, i) => (b.startsWith('KEY_') && layout ? layout.keys[Number(b.slice(4)) - 1]?.label ?? b : null)),
    outputs: Object.entries(out).filter(([, v]) => v).map(([k]) => k),
    display: out.tft ? 'tft' : out.oled ? 'oled' : null, hid, hid_transport: hidTransport, interval_ms: intervalMs,
  }
  const power: PowerProfile = sleeps
    ? { sleeps: true, cycle_ms: intervalMs, awake_ms: Math.min(intervalMs, 60 + slowSensors.length * 40), sleep_uA: tool.sleep_uA, note: `light sleep between samples (${tool.sleep_uA} uA MCU)` }
    : idleDelay && !hid
    ? { sleeps: true, cycle_ms: idleDelay, awake_ms: 0.2, sleep_uA: tool.sleep_uA, note: `idles in delay(${idleDelay}) between events (${tool.sleep_uA} uA MCU)` }
    : { sleeps: false, cycle_ms: intervalMs, awake_ms: intervalMs, sleep_uA: tool.sleep_uA, note: hid ? 'stays awake to report movement and keys' : battery && !esp ? 'this MCU idles in delay() without a sleep mode in the template' : 'always awake' }

  return {
    files: [
      { path: `${SKETCH}/${SKETCH}.ino`, content: ino },
      { path: `${SKETCH}/config.h`, content: config },
      { path: 'platformio.ini', content: pio },
    ],
    libraries: installable.map((l) => ({ name: l.name, version: l.version })),
    alarm: alarmExpr,
    fqbn: tool.fqbn,
    family,
    mcu: mcu?.mpn ?? 'unknown MCU',
    sim,
    power,
    hid: hid ? `${hidTransport ?? 'unsupported'} ${hid}` : null,
  }
}
