# ProtoForge

**Describe a device in plain English. Get a buildable, validated hardware package.**

> "A desk sensor that shows temperature and humidity on a small screen, beeps if CO2 goes above 1000 ppm, and runs off USB-C."

ProtoForge turns that into a structured spec, real orderable parts with rationale, a schematic, a routed PCB with Gerbers, compiling firmware, and a 3D-printable enclosure generated from the actual board geometry. Every design is checked by deterministic electrical and mechanical validation.

Built solo for the [Fireworks Ultra-fast Buildathon](https://ultra-fast-buildathon.fireworks.ai/) (Dec 14–20, 2026).

## Status

| Stage | State |
|---|---|
| 1. Intent → Spec | ✅ live (LLM, schema-validated, repair loop) |
| 2. Spec → Parts | ✅ live (LLM picks from catalog candidates only; support parts added by rules) |
| 3. Pin assignment + netlist | ⏳ M1 |
| 4. Schematic + PCB (tscircuit) | ⏳ M1 |
| 5. Enclosure (manifold-3d) | ⏳ M1 / differentiator in M4 |
| 6. Firmware (arduino-cli compile) | ⏳ M1 |
| 7. Checks | ⏳ M2 (catalog + unmet-requirement checks live) |
| 8. BOM + pricing / 9. Export zip | ⏳ M1 |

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

16 parts covering golden prompt #1 (ESP32-C3-MINI-1, SHT40, SCD40, SSD1306 OLED module, AP2112K-3.3, USB-C receptacle, passive buzzer + NPN driver + flyback diode, 0603 passives).

**All parts are currently `verified: false`.** They were entered from the author's knowledge and still need checking against datasheets and LCSC. Each part lists its outstanding fields in `verify_todo`; `npm run validate-catalog` prints them. The pipeline refuses unverified parts unless `ALLOW_UNVERIFIED_PARTS=1`, and when allowed it emits a warning check.

## How we used Fireworks Nexus

- **Building:** the codebase was written with Claude Code running through `nexus claude` (Nexus Auto), with the author reviewing, testing and making the calls.
- **Running:** the app's own LLM calls (spec extraction, part selection) go through Nexus Auto by default.
- _Dashboard screenshots and specifics: to be added before submission._

## AI assistance and prior work disclosure

- This project was started during the buildathon (Dec 14, 2026). No prior code.
- Most code was written by an AI coding agent (Claude Code via Fireworks Nexus) under the author's direction and review.
- Third-party libraries: Next.js, React, Tailwind CSS (MIT), Hono (MIT), Zod (MIT). Planned: tscircuit (MIT), manifold-3d (Apache-2.0). arduino-cli (GPL-3.0) will be invoked as an external program only, never linked.
