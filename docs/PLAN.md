# ProtoForge — Hackathon Build Plan

## Context
Solo entry for the Fireworks Ultra-fast Buildathon (open + closed model option). The deadline is **Sun Dec 20, 11:59 PM PST**, so the budget is about 6.5 days from Dec 14. The repo is empty apart from the initial commit. The product follows the attached spec: plain-English device description → buildable hardware package (spec, BOM, schematic, PCB/Gerbers, enclosure STLs, compiling firmware, report) as one zip.

Decisions locked in by the user:
- **No hardware.** This is a pure software project. Live flashing (differentiator A), the physical unit and "firmware runs on a real board" are cut. Firmware still has to **compile** via arduino-cli.
- **Differentiator: B, real enclosures.** Snap-fit lid, heat-set insert bosses, labeled/embossed cutouts and deterministic fit validation.
- **Deploy:** Docker image built locally with OrbStack and run on AWS, with Cloudflare in front for DNS/TLS.
- **Nothing gets built until the user says "go" for M0.**

Hackathon requirements folded in: Nexus must do meaningful work on the build (all coding goes through `nexus claude`); a public GitHub repo; a README with a "How we used Nexus" section and an AI-use/prior-work disclosure; a demo video with the "favorite Nexus feature" segment; and a Nexus dashboard screenshot.

## Key decisions
- **App LLM:** `lib/llm.ts` uses the `openai` npm SDK with a configurable `baseURL`, so one client covers both **Fireworks** (OpenAI-compatible) and **OpenAI**. The default is a strong Fireworks-hosted open model with JSON-schema structured output; the model ID goes in `.env` and gets verified against the Fireworks model list at M0. This choice: (1) strengthens the Fireworks story with the judges, (2) makes it possible to switch to an OpenAI model with one env var if quality or latency is worse, and (3) only needs one dependency. On the user's question: OpenAI models are good at structured output. Use one only as the fallback, not as the headline.
- **Backend:** a separate **Hono** server (Node), proxied by Next. Long jobs (autoroute, arduino-cli, retries) and SSE should not live inside Next dev's hot-reloading route handlers. `npm run dev` runs both through `concurrently`.
- **Node 22 LTS** goes in `.nvmrc` and the Docker base image. The local Node 26 risks missing prebuilt binaries for better-sqlite3.
- **Licensing:** tscircuit (MIT), manifold-3d (Apache-2.0), better-sqlite3 (MIT), zod (MIT), shadcn/ui (MIT). arduino-cli is GPL-3.0, but it is only invoked as an external CLI and never linked, which is acceptable. This gets noted in the README.
- **Deploy target:** AWS App Runner, or Lightsail Containers if App Runner's limits bite, using an ECR image. A Cloudflare DNS record proxies to it. Cloudflare Workers can't run arduino-cli or child processes, so Cloudflare is the edge only.

## Repo layout
As specified (`/app`, `/lib/{schemas,catalog,pipeline,pcb,enclosure,firmware,checks}`, `/lib/llm.ts`, `/fixtures/golden`, `/scripts`), with one addition: `/server` for the Hono app (API + SSE + job runner).

## Milestones (scaled to about 6.5 days)
- **M0 (Dec 14–15): scaffold.** Next 15 + Tailwind + shadcn; Hono server; `npm run dev`; Zod schemas for every artifact (Spec, PartSelection, Netlist, BoardGeometry, Enclosure, Firmware, CheckResult, BOM, StageEvent); `llm.ts` with structured output and a 2-attempt repair loop; SQLite + an on-disk content-hash stage cache; a catalog with about 10 verified parts for golden #1 (ESP32-C3 module, USB-C, AP2112K-3.3, SHT40, SCD40, SSD1306, buzzer + NPN, 0603 R/C) plus `scripts/validate-catalog`; `.env.example`; README skeleton including the Nexus section. Then **stop for review.**
- **M1 (to Dec 16 midday):** golden #1 end to end in a bare UI: spec → parts → netlist → tscircuit PCB/Gerbers → manifold enclosure → firmware compiles → BOM → zip.
- **M2 (to Dec 17):** every check plus the Fix flow; golden #2 (USB-C macro pad with WS2812B) passes.
- **M3 (to Dec 18 midday):** the real UI with tabs, the streaming timeline, and R3F views of the PCB and of the board inside the case (exploded view, lid toggle).
- **M4 (to Dec 19 midday): differentiator B.** Snap-fit lid; heat-set boss option; embossed cutout labels; fit checks (boss ↔ hole ≤ 0.1 mm, connector ↔ cutout within tolerance, height clearance, no-support printability by overhang angle); a visual fit report.
- **M5 (Dec 19–20):** golden cache and fallback; Docker image with arduino-cli and the esp32 core; deploy to AWS behind Cloudflare; README; backup demo video; HackerSquad submission with the Nexus screenshot.
- **Freeze (Dec 20 evening):** rehearse, fix only demo-breaking bugs, submit with plenty of margin before 11:59 PM PST.

## Revised demo script (3 min, no hardware)
1. Type prompt #1 → stages stream.
2. Parts with rationale → PCB in 3D → board inside the case, exploded view.
3. Show the checks. Enter "make it run on a coin cell" → the power-budget check fails → Fix → it reruns.
4. **Enclosure deep dive:** fit report, snap-fit lid, labeled cutouts; swap a part (e.g. a bigger OLED) → the case regenerates and the fit checks re-pass.
5. Firmware compile log is green → download the package → BOM total.
6. Video only: the Nexus segment.

## Top risks
1. **tscircuit autorouting and Gerber export from Node** is the biggest unknown. Spike it first thing in M1. Fallback: ship a precomputed routed board for the golden prompts from fixtures.
2. **arduino-cli + ESP32 core**: about 1 GB to download and a slow first compile. Install it locally at M1 and cache the core in the Docker layer.
3. **Catalog accuracy**: datasheet values have to be verified by hand. Keep the catalog to exactly what golden #1 and #2 need, and mark anything unverified `verified:false`.

## Verification
- `npm run dev` brings up the UI and API; `GET /api/health` returns ok.
- `npm test` (Vitest): every check has a pass fixture and a fail fixture, plus the golden snapshot test with replayed LLM fixtures.
- `scripts/smoke`: runs golden #1 and asserts the zip has every expected file.
- Gerbers open in a standard Gerber viewer (e.g. tracespace); the STLs slice cleanly in PrusaSlicer/Cura.
- The deployed URL completes golden #1 live in under 90 s, with cached fallback.
