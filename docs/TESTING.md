# Boxing Mate Testing Guide

## Commands

| Command | Purpose |
| --- | --- |
| `npm run typecheck` | Run TypeScript strict type-checking for both frontend/tests (`tsconfig.json`) and Node server (`tsconfig.server.json`) |
| `npm test` | Run all unit, server HTTP, and React integration tests once (`vitest run`) |
| `npx vitest run src/core/__tests__ --environment node` | Run all pure core tests in Node without DOM globals, verifying zero DOM coupling |
| `npm run test:watch` | Run Vitest in interactive watch mode |
| `npm run build:server` | Compile `server/` and shared `src/core/` to `dist-server/` via `tsconfig.server.json` |
| `npm run build` | Run dual `typecheck`, build Vite bundle (`dist/`), and compile Node server (`dist-server/`) |
| `npm run dev` | Start Vite local development server (`127.0.0.1:5852`, proxies `/api` -> `127.0.0.1:5853`) |
| `npm run dev:server` | Compile and run Node API server on `127.0.0.1:5853` (`BOXING_MATE_API_DEV=1`) for Vite proxy |
| `npm start` | Start single-process production server (`dist/` + `/api/*` on `127.0.0.1:5852`) |
| `npm run preview` | Preview built production bundle locally (`127.0.0.1:5852`) |

## Test Layers

1. **Core Pure Unit Tests (`src/core/__tests__/`)**
   - `types.test.ts`: upper & lower-body `POSE_LANDMARK` index constants, frozen domain enums/ranks, `MIN_ROUND_DURATION_SECONDS`/`MAX_ROUND_DURATION_SECONDS` (`10..600`), `ROUND_DURATION_PRESETS_SECONDS`/`ROUND_DURATIONS_SECONDS` alias, and `normalizeRoundDurationSeconds`.
   - `settings.test.ts`: defaults, custom `10..600`s duration rounding/clamping and `NaN`/non-numeric fallback to `180`, v0 `durationMinutes` migration, backwards-compatible `voiceBackend` migration/validation, corrupt inputs, prototype pollution, Proxy traps, URL sanitization, storage round-trips.
   - `roundTimer.test.ts`: `10..600`s round lifecycles (10s, 15s, 30s, 31s, 60s, 120s, 180s, 600s), countdown ticks, conditional 30s/10s warnings (`> 30s` / `> 10s`), pause/resume, `endEarly` across phases, huge jumps, backwards/NaN timestamps, non-mutating snapshots.
   - `analyzer.test.ts`: guard drop anatomy calibration (normal MediaPipe high guard vs chest/waist drops) & debouncing, guard-drop context (`guardDropsWhilePunching` vs `guardDropsIdle`, `dominantGuardDropSide`, `lateRoundGuardDrops`), lateral & front-facing camera `-z` straight/hook punch detection with retraction hysteresis, combo bursts (`<= 900ms`, `comboCount`, `longestCombo`, `singleShotRatio`, `avgComboLength`), pause/frame-gap resilience (including completed post-combo exchange preservation across `notifyPause()`), active-time 3-phase pace (`openingPacePpm`, `midPacePpm`, `finishPacePpm`, clamped `<= 10_000` on ultra-short rounds), 5+s lulls, scale-invariant head movement variance & `postComboHeadMovementPercent` (`<= 800ms`), footwork & stance heuristics (waist-up visibility gating & `< 15%`/`< 5`-frame `untracked` normalization, `>= 400ms` debounced narrow/crossed-feet detection across normal/mirrored frames and pause resets, `~4.5s` rolling flat-footed mobility immune to punch shoulder rotation + cooldown gating + pause/gap mobility preservation, scale-invariant `active`/`sharp` classification, `orthodox`/`southpaw`/`switch`/`unknown` stance inference, and live `AnalyzerFrameResult.footworkState`), chronological & deduplicated `keyMoments` timeline (`<= 6`), context-aware observation cues (`single_shots`, `left_guard_drop_punching`, `right_guard_drop_punching`, `left_heavy`, `right_heavy`, `combo_flurry`, `post_combo_head`, `crossed_feet`, `flat_footed`, `positive`), invalid frame & subnormal resilience.
   - `cueScheduler.test.ts`: category/priority ranking (`pacing > guard > footwork > lull > head_movement > positive`), global (5500ms), per-issue (12000ms), and per-category anti-monopoly (default `{ guard: 12000 }` + custom overrides) cooldowns, critical pacing global & category cooldown bypass, backwards/NaN timestamps, reset.
   - `voice.test.ts`: all 7 expressive persona presets (`Championship Hype`, `Iron Viper`, `Philly Cornerman`, `Ring Professor`, `No-Mercy Drill`, `Flow Counterpuncher`, `Custom Voice`), frozen `ttsInstructions`/`elevenLabsSettings`, deterministic 3-variation cue phrasing rotation from `cue.id` across all 17 cue keys & 7 personas & fallback (verifying `<= 160` char length and zero control chars for TTS LRU cache), `NoopVoiceAdapter`, `HttpTtsVoiceAdapter` (endpoint validation, payload, timeouts, `stop()` race & concurrent tracking).
   - `apiPath.test.ts`: pure, DOM-free `normalizeBaseUrl` and `resolveAppPath` normalization across `/boxing-mate/`, custom prefixes, and root `'/'`, plus adversarial rejection of unsafe schemes, `//`, control chars, and `..` traversal tokens.
   - `summary.test.ts`: `DeterministicSummaryAdapter` (concise `<= 10`-word headlines, 1–2 `<= 14`-word strengths, 1–2 `<= 16`-word improvements, and anti-cliché `<= 30`-word persona-flavored `spokenText` across all 7 personas, guard-drop-while-punching attribution without blaming idle hands + singular/plural grammar, single-shot vs. combo flurry critique without false `"0% single shots"` on legacy payloads, 3-phase pace & post-combo head exit analysis, footwork/stance drills & praise when tracked without inventing critique or leaking contradictory stats when `untracked`, backwards-compatible legacy telemetry defaulting footwork scorecard to `untracked`/`100`/`unknown`, `roundDurationSeconds` and `NaN`/`Infinity`/`1e308` clamping on scorecard), `HttpLlmSummaryAdapter` (payload validation, control-char rejection, empty override fallback, deterministic fallback on offline/HTTP error/timeout/invalid JSON).
   - Must pass under BOTH default Vitest (`jsdom`) and `--environment node` (no DOM globals or real wall-clock timers).

2. **Browser Runtime Unit Tests (`src/runtime/__tests__/runtime.test.ts`)**
   - `WebAudioBell`: synchronous gesture unlock, countdown/start/clapper/end tone synthesis, `dispose()`, safe no-op fallback when `AudioContext` is absent.
   - `WebSpeechVoiceAdapter` & `selectVoiceForPersona`: synchronous gesture unlock, voice ranking (`Natural`/`Neural`/`Google`/`Enhanced`/`Premium`/`Siri` over robotic defaults + gender matching without `female`/`male` substring collisions), 7-persona pitch/rate tuning, `stop()` promise settling, safe no-op fallback when `speechSynthesis` is absent.
   - `HybridVoiceAdapter`: synchronous dual unlock, base-aware `/boxing-mate/api/tts` Web Audio `decodeAudioData` playback in `'auto'` mode (plus injectable `endpoint` overrides), fallback to `WebSpeechVoiceAdapter` on `503`/network/decode errors, `'auto'` + `'custom'` persona routing to `customVoiceEndpoint`, `'browser'` bypass even with `'custom'` persona & endpoint, `'custom'` routing, generation-guarded `stop()`/`interrupt` cancellation across `fetch`/`decodeAudioData`/active sources, and `dispose()`.
   - `WakeLockManager`: acquisition, `visibilitychange` re-acquisition, full sentinel/document listener cleanup on `release()`/`dispose()`.
   - `RoundRecorder`: MIME selection fallback, chunk collection, `Blob` ObjectURL creation, guaranteed revocation on `dispose()`.
   - `DemoPoseGenerator`: deterministic 33-landmark choreography driving punches, guard drop, orthodox footwork + crossed-feet window, and lull through the real `BoxingAnalyzer`, plus `renderDemoBoxerScene` lower-body limb drawing.
   - `PoseTracker` & `requestCameraStream` & `drawPoseOverlay`: MediaPipe `PoseLandmarker` wrapper, monotonic timestamp check, init/permission error guidance, upper + lower-body canvas overlay drawing with visibility gating and `setLineDash` safety.

3. **Node HTTP Server Tests (`server/__tests__/server.test.ts`)**
   - Executed in pure Node (`// @vitest-environment node`) with a real `http.Server` bound to ephemeral port `0` and temporary `distDir` fixtures.
   - `.env` parsing & `ServerConfig`: BOM/tab-`export` handling, comment/blank-line skipping, quote stripping, prototype-pollution protection, non-overwrite of existing `process.env`, `HOST=0.0.0.0` container binding (including overriding `.env` `HOST=127.0.0.1` via `env`), `PORT=0` fallback, `BASE_PATH` normalization/validation (`'/boxing-mate'` default, `'/'` -> `''`, custom paths, and rejecting control chars/`..`/`//`), `LLM_TIMEOUT_MS`/`TTS_TIMEOUT_MS` clamping, `TTS_PROVIDER` precedence (`local` > `elevenlabs` > `openai` > `none`), `LOCAL_TTS_URL` credential rejection, ElevenLabs voice ID traversal protection, `BOXING_MATE_API_DEV=1` port `5853` vs canonical `5852`.
   - Container, Vite config & Production Bundle invariants: verifies `.dockerignore` excludes `.env`, `.env.*`, `.git`, `node_modules`, `dist`, `dist-server`, `coverage`, `*.log`, and `.DS_Store`; `Dockerfile` uses multi-stage `node:22-alpine` (`builder` + `runtime`), copies only `package.json`/`dist`/`dist-server` with `--chown=node:node`, runs as non-root `USER node`, sets `EXPOSE 5852` + `/api/health` `HEALTHCHECK`; `docker-compose.yml` configures default `boxing-mate` (`127.0.0.1:5852:5852`, `env_file` `required: false`, `HOST=0.0.0.0`, `PORT=5852`, `extra_hosts: host.docker.internal:host-gateway`), optional `dev` profile (`boxing-mate-api-dev` + `boxing-mate-web-dev`), and optional `kokoro` profile (`kokoro-tts` bound to `127.0.0.1:8880:8880`); `vite.config.ts` defaults (`base: '/boxing-mate/'`, `127.0.0.1`, `/api` + `/boxing-mate/api` rewrite proxy to `http://127.0.0.1:5853`) and `VITE_HOST` / `VITE_API_PROXY_TARGET` / `VITE_BASE_PATH` overrides; and real programmatic Vite build verifying `dist/index.html` asset/manifest/icon paths and `manifest.webmanifest` (`start_url`, `scope`, `icons`) all start with `/boxing-mate/` and serve cleanly through `createBoxingMateServer`.
   - `GET /api/health` & `GET /boxing-mate/api/health`: verifies `basePath`, LLM & TTS readiness payload without leaking configured API keys or `LOCAL_TTS_URL` credentials/host details, plus `405` on unsupported methods and `404` on unknown `/api/*` and `/boxing-mate/api/*` routes.
   - `POST /api/summary` & `POST /boxing-mate/api/summary`: mocked Gemini Flash (`x-goog-api-key` header, anti-cliché concise prompt rules `<= 8`/`<= 12`/`<= 14`/`<= 28` words + enriched telemetry/`footworkAndStance`/`keyMoments` payload), mocked OpenAI (`Authorization: Bearer ...`), authoritative scorecard preservation, integer `roundDurationSeconds` `10..600` validation & backwards-compatible optional telemetry validation (`400` on out-of-range metrics, invalid footwork/stance enums, or malformed/`>6` `keyMoments`; `200` on real `BoxingAnalyzer.getTelemetry(...)` payloads including ultra-short 16ms and full-body footwork payloads), unconfigured fallback, `AbortController` timeout fallback, upstream non-2xx fallback, ASCII control-char and over-length rejection fallback, `413` oversized body (> 64KB, including 1.5MB chunked `ReadableStream`/`http.request`), `400` invalid JSON/schema/event items, `405` unsupported methods.
   - `POST /api/tts` & `POST /boxing-mate/api/tts`: ElevenLabs (`xi-api-key` + per-persona voice ID + `voice_settings`), OpenAI TTS (`gpt-4o-mini-tts` + expressive default voices + persona `instructions`, omitting `instructions` on `tts-1`), Local Mac mini TTS (`{ model, input, voice, persona, response_format }`), bounded LRU `TtsAudioCache` (`X-TTS-Cache: MISS` -> `HIT` for short cues `<= 160` chars, `BYPASS` for `> 160` chars, and `MAX_CACHE_ENTRIES = 128` / `MAX_CACHE_BYTES = 16MB` LRU eviction), `503` unconfigured, `400` invalid JSON/empty/control chars/`> 1200` chars/invalid persona, `413` oversized (> 16KB chunked), `405` unsupported methods, `504` timeout with `AbortController`, `502` malformed/CRLF-tainted/multi-type `Content-Type` (`audio/mpeg\r\nSet-Cookie: x=1`, `audio/`, `audio/mpeg, text/html`, `audio/svg+xml`) / upstream error / `> 5MB` audio cap.
   - Dual Prefixed & Tailscale-Stripped Static Routing + Security: verifies `/boxing-mate`, `/boxing-mate/`, `/boxing-mate/assets/...`, `/boxing-mate/manifest.webmanifest`, `/boxing-mate/icon.svg`, and Tailscale-stripped `/`, `/assets/...` all return `200` without `301`/`302` redirect loops, non-matching partial segments like `/boxing-mate-other/api/health` never match `/api/health`, MIME types (`.html`, `.js`, `.css`, `.svg`, `.webmanifest`, `.wasm`), `HEAD` handling, immutable asset `Cache-Control`, SPA fallback to `index.html`, `404` for missing asset extensions, protocol-relative `//` & non-origin `400` rejection (including `/boxing-mate//...`), raw HTTP `../` and `%2e%2e` / `%2e%2e%2f` traversal blocking (including `/boxing-mate/../package.json`, `/boxing-mate/%2e%2e/package.json`, `/boxing-mate/../api/health`), NUL-byte `400` rejection (`/boxing-mate/%00`), and `realpath` symlink escape `403` blocking (`/boxing-mate/escape-link.txt`).

4. **Vertical Slice UI & Integration Tests (`src/__tests__/App.test.tsx`, `src/__tests__/App.integration.test.tsx`)**
   - Executed in Vitest with `jsdom`, `@testing-library/react`, and `@testing-library/jest-dom`.
   - `App.integration.test.tsx` exercises the complete Demo Mode round lifecycle (`Start Round` -> synchronous audio/speech unlock -> 3s `HANDS UP` countdown -> active punches, live **Footwork** HUD transitions `BASE OK`/`FEET CROSSED`, & live cues -> `Pause`/`Resume` -> early `End Round` and natural `0:00` expiration -> `voice.stop()` silencing in-flight cues without calling `voice.speak()` for the summary -> silent text-only `SummaryModal` scorecard including **Footwork** tile & concise strengths/fixes without audio replay controls -> `Next Round` reset to `FEET OUT OF FRAME`), untracked `"Feet out of frame"` rendering, quick `1:00`/`2:00`/`3:00` presets and custom **Min (0–10)** / **Sec (00–55)** selectors with `0:10`–`10:00` clamping, all 7 Voice Coach personas, plain-English **Voice Quality Status Card** (`HD Coach Voice (ElevenLabs)` / `HD Local Voice (Mac mini)` / `Basic Phone Voice`) & offline fallback via `/boxing-mate/api/health`, collapsible **Advanced Audio** (`Voice Engine Override` + `Custom TTS Endpoint`), `Test Voice` routing `/boxing-mate/api/tts` in `auto` mode, default `/boxing-mate/api/summary` submission, countdown cancellation, and Replay Mode video `ObjectURL` cleanup—using the REAL `RoundTimer`, `BoxingAnalyzer`, `CueScheduler`, `DeterministicSummaryAdapter`, `HttpLlmSummaryAdapter`, and `DemoPoseGenerator` without mocking `src/core/`.

## Mac mini + Tailscale Funnel Verification

1. **Docker Compose (Primary One-Command Startup)**:
   - Clone into `~/projects`: `mkdir -p ~/projects && cd ~/projects && git clone https://github.com/sweetestsj/boxing-mate.git && cd boxing-mate`
   - Validate config: `docker compose config` (works even without `.env`).
   - Start container: `docker compose up -d --build`
   - Verify health (both stripped and prefixed): `curl http://127.0.0.1:5852/api/health`, `curl http://127.0.0.1:5852/boxing-mate/api/health`, and `docker compose ps` (wait for `healthy` status).
   - Expose over Tailscale Funnel on shared port: `tailscale funnel --bg --set-path /boxing-mate 5852` and open `https://<mac-mini>.ts.net/boxing-mate/` on mobile.
   - Optional local Mac mini TTS check: set `LOCAL_TTS_URL=http://host.docker.internal:8880/v1/audio/speech` in `.env` and verify `/boxing-mate/api/health` reports `tts: { configured: true, provider: "local" }`.
2. **Docker Compose Dev Profile (Option B Live Reload)**:
   - Stop production container if running: `docker compose down`
   - Start dev containers: `docker compose --profile dev up --build boxing-mate-web-dev`
   - Verify Vite + API proxy: `curl http://127.0.0.1:5852/boxing-mate/api/health` and `curl http://127.0.0.1:5852/api/health`
3. **Native Option B (Vite Dev + API Proxy)**:
   - Terminal 1: `npm run dev:server` (check `curl http://127.0.0.1:5853/api/health`)
   - Terminal 2: `npm run dev` (check `curl http://127.0.0.1:5852/boxing-mate/api/health`)
   - Terminal 3: `tailscale funnel --bg --set-path /boxing-mate 5852` and open `https://<mac-mini>.ts.net/boxing-mate/` on mobile.
4. **Native Production Single-Process**:
   - Run `npm run build && npm start`
   - Verify `curl http://127.0.0.1:5852/api/health`, `curl http://127.0.0.1:5852/boxing-mate/api/health`, and `tailscale funnel --bg --set-path /boxing-mate 5852`.

## Determinism & Hygiene Rules

- **No core mocking**: Never mock `src/core/` modules when testing core logic, server endpoints, or UI integration.
- **Injectable clocks, timers, and adapters**: Use `vi.useFakeTimers()` + `vi.advanceTimersByTimeAsync(...)` for rAF/timer integration flows, explicit `timestampMs` in core unit tests, injectable browser capability factories at `src/runtime/` boundaries, and injectable `FetchLike` + ephemeral port `0` in `server/__tests__/`.
- **Adversarial & boundary coverage**: Cover `null`/`undefined`, wrong types, `NaN`/`Infinity`, subnormal durations, out-of-range values, non-monotonic timestamps, legacy schema migration, dangerous URL schemes, Proxy traps, storage exceptions, missing browser APIs, ObjectURL cleanup, oversized payloads, control characters, path traversal, and symlink escapes.
- **Clean state between tests**: Clear `localStorage` in `beforeEach`, restore `vi.useRealTimers()` / `vi.restoreAllMocks()` / `vi.unstubAllGlobals()` in `afterEach`, close ephemeral HTTP servers and remove temp directories in `afterEach`, and rely on `cleanup()` in `src/test/setup.ts`.

## Continuous Integration

`.github/workflows/ci.yml` runs on every `push` to `main` and every `pull_request` using Node.js 22:

1. `npm ci`
2. `npm run typecheck`
3. `npm test`
4. `npm run build`
