# ProtoForge

**Describe a device in plain English. Get a buildable, validated hardware package.**

> "A desk sensor that shows temperature and humidity on a small screen, beeps if CO2 goes above 1000 ppm, and runs off USB-C."

ProtoForge turns that into a structured spec, real orderable parts with rationale, a schematic, a routed PCB with Gerbers, compiling firmware, and a 3D-printable enclosure generated from the actual board geometry. Every design is checked by deterministic electrical and mechanical validation, and a finished design can be ordered: made, tested and shipped to the customer's address.

Built solo for the [Fireworks Ultra-fast Buildathon](https://ultra-fast-buildathon.fireworks.ai/) (Dec 14–20, 2026).

## What it makes

From one sentence (a gaming mouse, a macro pad, a game controller, a TV remote, a rover robot, a pulse watch, a plant waterer, a kitchen scale...):

| Output | How |
|---|---|
| Spec | Nexus model, schema-validated with a repair loop; 37 device functions incl. USB/Bluetooth mouse, keyboard and gamepad |
| Parts | Nexus picks only from a 75-part catalog (ESP32-C3/C6/S3, RP2040, nRF52840, sensors, HID inputs, displays, motors, IR, audio, storage); power path (a 600 mA or 1 A regulator, sized to the worst-case load) and datasheet support parts added by rules |
| Netlist | Nexus assigns pins (I2C, SPI, ADC, PWM aware); nets built from catalog wiring rules |
| Board | Product-aware placement + tscircuit autorouting, 2 layers, Gerbers, drill, pick-and-place; real land patterns where known. Keyboards: switches on the 19.05 mm grid in real layouts (60% ANSI, 40% ortholinear, numpad/macropad), MX footprints, per-key LEDs in the switch window, a diode matrix past 16 keys. Mice: clicks under the shell's click panels, wheel and middle click, thumb buttons on the edge. The drawing and the 3D board show the routed copper (both layers, pads, vias); click any part for what it is, why it was chosen, its price, LCSC number, datasheet and nets, and swap it for a catalog part that does the same job |
| Case | manifold-3d CSG: soft shells fitted around the board (an AirTag-like puck, a pebble, a capsule, a rounded case) with smooth domed tops, rounded bottom edges and a flat face at the USB-C port; a box; an ergonomic mouse shell (flexing click panels with nubs, sized scroll wheel, thumb buttons, lens and glide pockets) or keyboard case whose lid is the 1.5 mm switch plate with stabilizer cut-outs; cut-outs for every connector, knob, lens and grille; printed button caps; wall or strap mounting. Any colour on the spectrum or a 2 to 5 colour gradient (bottom to top, printed with a gradient spool or filament changes at layer heights), in a matte, silk or gloss finish |
| Firmware | Template + catalog fragments for ESP32 / RP2040 / nRF52: HID reports, debounced inputs, alarms, displays, light sleep on battery; compiled with arduino-cli on the server |
| Checks | Deterministic: power budget, battery runtime (with sleep), I2C, pins, decoupling, USB-C, logic levels, routing, fit, HID support, compile |
| BOM | Per-unit cost at 1 / 10 / 100 units, including the assembly hardware (keycaps, stabilizers, feet, inserts) |
| Assistant | Ask about the built design ("make it cheaper", "make it look cooler"); a Nexus model answers in OpenUI Lang and the answer renders as live controls (part swaps with real prices, case shapes, colours and gradients, finishes, board colours, parameters, bigger edits) that each rebuild the design when applied |
| Order | Quote for 1 to 1000 units made and shipped (parts, boards, case, assembly and testing, shipping), an order request with the shipping address and a frozen copy of the package; the maker's inbox at `/orders` (admin token). No payment is taken in the app: the price is confirmed by email after a design review |

In the browser: follow the build live, ask the design assistant and apply its answers, change it in chat ("add a second button", "make it wireless"), customize every part, setting, colour and the case, try the device in a live simulation, follow a step-by-step build guide on the exploded 3D model, and inspect the Gerbers as manufactured.

### Product previews

The example cards show generated assemblies. Part selection can change their dimensions and aperture positions. New builds use the requested functions to select an enclosure and cut openings at the actual board coordinates. Use **Case** to hide the lid or separate the parts. A fitted bezel, when present, is included as `enclosure_trim.stl` in the ZIP. Print it flat and align it over the lid openings. Use translucent filament for a night-light dome. Display readings, illumination, lenses and knob caps illustrate the assembled product. Check sensor visibility, cap fit and slicer supports on a physical prototype. External probes and pumps connect separately.

**Honest scope.** A laptop, monitor or TV contains sub-assemblies nobody designs from a sentence (display panels, multilayer mainboards). ProtoForge designs the parts a maker can build (control boards, inputs, power, case) and lists the bought modules separately. Requirements no catalog part can meet are reported, and the rest of the device is still built.

## Principles

1. **Never hallucinate hardware.** The model only chooses from a curated catalog (`lib/catalog/parts/*.json`). Every MPN, pinout, voltage, current, I2C address, dimension and price comes from the catalog, never the model. If nothing fits, the stage reports what is missing.
2. **Typed artifacts everywhere.** Every stage input/output is a Zod schema (`lib/schemas`). Every LLM reply is validated; on failure the exact errors go back to the model (max 2 repairs), then the next provider, then a loud failure.
3. **The LLM decides; code verifies.** No LLM-as-judge for anything computable.
4. **Pure, cached stages.** Each stage is keyed by `sha256(stage, version, input)` and cached on disk; unchanged re-runs take milliseconds.
5. **Traceability.** Every decision carries a rationale shown in the UI, tagged `AI` or `rule`.

## Architecture

```
Browser ──► Next.js 15 (UI, :3000) ──/api/* rewrite──► Hono API (:8787)
                                                         ├─ pipeline orchestrator ─► stages (lib/pipeline/stages)
                                                         ├─ SSE event stream (stage_started / log / completed / failed / check_result)
                                                         ├─ SQLite (node:sqlite) project + stage-run index
                                                         └─ lib/llm.ts ─► Nexus Auto ─► Groq gpt-oss-120b ─► recorded replay
```

- **One language:** TypeScript end to end.
- **Hono instead of Next route handlers:** long-running jobs (autorouting, compiles) and SSE need a stable process, not hot-reloaded handlers.
- **No native modules:** SQLite via Node's built-in `node:sqlite`.

## Models

All LLM calls go through `lib/llm.ts`, using plain `fetch` against OpenAI-compatible Chat Completions with JSON-schema structured output.

| Order | Provider | Model | Why |
|---|---|---|---|
| 1 | Fireworks **Nexus Auto** | `auto` (routes to Fireworks-hosted open models: DeepSeek V4.1 Flash, GLM 5.3, Kimi K3) | primary; fast; the "Ultra-fast" DeepSeek route answers in ~3 s |
| 2 | Groq free tier | `openai/gpt-oss-120b` (open-weight, Apache-2.0) | free backup if Nexus is unavailable |
| 3 | Recorded replay | `fixtures/llm` | identical requests replay offline if every provider is down |

Settings: temperature 0.2, max 4000 tokens, JSON schema mode with fallback to JSON-in-prompt, max 2 repair attempts, 90 s timeout. Truncated (`finish_reason: length`) replies are treated as invalid, which guards against repetition loops.

## Running locally

Requires Node 24+.

```bash
npm install
cp .env.example .env      # then add NEXUS_API_KEY and/or GROQ_API_KEY
npm run dev               # UI on http://localhost:3000, API on :8787
```

Other scripts:

```bash
npm test                  # vitest
npm run typecheck
npm run validate-catalog  # schema + referential checks; lists unverified fields
npm run llm-check         # calls each configured provider with the real Spec schema
```

## Deployment

Single Docker image (UI + API) on an AWS Lightsail VM, exposed at `protoforge.aryabuilds.online` through a Cloudflare Tunnel (no public ports; TLS by Cloudflare):

```bash
# on the server, with .env containing the LLM keys and CLOUDFLARE_TUNNEL_TOKEN
docker compose up -d --build
```

## Catalog

75 parts in `lib/catalog/parts`. LCSC numbers for 17 of them were confirmed against LCSC's product pages (Dec 17, 2026); prices are still catalog estimates.

**All parts are still `verified: false`.** They were entered from the author's knowledge and still need a full datasheet check. Each part lists its outstanding fields in `verify_todo`; `npm run validate-catalog` prints them. The pipeline refuses unverified parts unless `ALLOW_UNVERIFIED_PARTS=1`, and when allowed it emits a warning check.

## Generative UI with OpenUI

The design assistant answers with UI, not text. It uses [OpenUI](https://www.openui.com) (`@openuidev/react-lang`, `@openuidev/lang-core` 1.3.1):

1. `lib/openui/assist.ts` defines a ProtoForge component library with `defineComponent` / `createLibrary`: `Answer`, `Text`, `Warning`, `Stats`/`Stat`, `Section`, and the design controls `PartSwap`, `ShapePick`, `ColorPick`, `FinishPick`, `MaskPick`, `ParamSet`, `EditButton` (Zod props).
2. The system prompt is generated from that library with `library.prompt()` (OpenUI Lang syntax, component signatures, streaming order), plus ProtoForge rules and examples. The user message carries the built design: every swappable part with its real catalog alternatives and prices, the parameters, cost, size, open checks and the allowed shapes, colours and finishes.
3. `POST /api/projects/:id/assist` streams the model's OpenUI Lang straight from Nexus (`streamText` in `lib/llm.ts`, Groq as backup). When the stream ends, the server parses the answer with OpenUI's `createParser`. If it does not parse (no root, unknown components, missing props), or no model is reachable, a rule-based answer built from the same design data replaces it.
4. `app/components/Assistant.tsx` renders the stream with OpenUI's `<Renderer isStreaming>`, so controls appear while the model is still writing. Each control fires `useTriggerAction` with a typed action (`pf_part`, `pf_shape`, `pf_color`, `pf_finish`, `pf_mask`, `pf_param`, `pf_edit`). `onAction` sends it to the same customize and edit endpoints as the rest of the app, which validate it again server side.
5. The controls show facts from the design, not from the model: the part number and price change come from the catalog. A control that names a part, role, parameter or colour the design does not have renders nothing.

Tests: `tests/assist.test.ts` (prompt contents, parsing a recorded Nexus answer, rejecting bad answers, the fallback, streaming and provider fallback).

## How we used Fireworks Nexus

- **Building:** the codebase was written with Claude Code running through `nexus claude` (Nexus Auto), with the author reviewing, testing and making the calls.
- **Running:** every model call in the app goes through Nexus Auto: spec extraction, part selection, pin assignment, chat edits of a design, and the design assistant's streamed OpenUI answers. The UI credits the model that served each design (e.g. DeepSeek Ultra-fast, GLM).
- _Dashboard screenshots and specifics: to be added before submission._

## AI assistance and prior work disclosure

- This project was started during the buildathon (Dec 14, 2026). No prior code.
- Most code was written by an AI coding agent (Claude Code via Fireworks Nexus) under the author's direction and review.
- Third-party libraries: Next.js, React, Tailwind CSS (MIT), Hono (MIT), Zod (MIT), OpenUI `@openuidev/react-lang` and `@openuidev/lang-core` (MIT). tscircuit (MIT), manifold-3d (Apache-2.0), three.js / react-three-fiber (MIT). arduino-cli (GPL-3.0) and the ESP32 / RP2040 Arduino cores run as external programs on the server, never linked.
