# Boxing Mate Testing Guide

## Commands

| Command | Purpose |
| --- | --- |
| `npm run typecheck` | Run TypeScript strict type-checking (`tsc --noEmit`) with `noUnusedLocals` and `noUnusedParameters` |
| `npm test` | Run all unit and component tests once (`vitest run`) |
| `npx vitest run src/core/__tests__ --environment node` | Run all pure core tests in Node without DOM globals, verifying zero DOM coupling |
| `npm run test:watch` | Run Vitest in interactive watch mode |
| `npm run build` | Run typecheck and build production bundle (`tsc --noEmit && vite build`) |
| `npm run dev` | Start Vite local development server |
| `npm run preview` | Preview built production bundle locally |

## Test Layers

1. **Core Pure Unit Tests (`src/core/__tests__/`)**
   - `types.test.ts`: landmark index constants, frozen domain enums/ranks.
   - `settings.test.ts`: defaults, v0 migration, corrupt inputs, prototype pollution, Proxy traps, URL sanitization, storage round-trips.
   - `roundTimer.test.ts`: 1/2/3-min round lifecycle, countdown ticks, 30s/10s warnings, pause/resume, `endEarly` across phases, huge jumps, backwards/NaN timestamps, non-mutating snapshots.
   - `analyzer.test.ts`: guard drop debouncing, punch detection & retraction hysteresis, lateral & forward `z` punches, early/late half pace & drop-off %, 5+s lulls, scale-invariant head movement variance, positive cues, invalid frame resilience.
   - `cueScheduler.test.ts`: category/priority ranking, global (5500ms) & per-issue (12000ms) cooldowns, critical pacing global-cooldown bypass, backwards/NaN timestamps, reset.
   - `voice.test.ts`: all 5 persona presets, persona cue phrasing & fallback, `NoopVoiceAdapter`, `HttpTtsVoiceAdapter` (endpoint validation, payload, timeouts, `stop()` abort).
   - `summary.test.ts`: `DeterministicSummaryAdapter` (40–65 word spoken script across personas, scorecard metrics, zero-punch/short rounds), `HttpLlmSummaryAdapter` (payload validation + deterministic fallback on offline/HTTP error/timeout/invalid JSON).
   - Must pass under BOTH default Vitest (`jsdom`) and `--environment node` (no DOM globals or real wall-clock timers).

2. **UI & Runtime Integration Tests (`src/__tests__/`, `src/components/__tests__/`, `src/runtime/__tests__/`)**
   - Executed in Vitest with `jsdom` environment configured in `vite.config.ts` and `src/test/setup.ts`.
   - Uses `@testing-library/react` and `@testing-library/jest-dom` matchers with deterministic `cleanup()` in `afterEach`.
   - Browser hardware APIs (camera `MediaStream`, MediaPipe WASM, Web Speech `speechSynthesis`, Web Audio) are stubbed only at the `src/runtime/` adapter boundary—never inside `src/core/`.

## Determinism & Hygiene Rules

- **No core mocking**: Never mock `src/core/` modules when testing core logic or UI integration.
- **Injectable clocks, time, and fetch**: Pass explicit `timestampMs` values to `RoundTimer`, `BoxingAnalyzer`, and `CueScheduler`, and inject `FetchLike` (with `vi.useFakeTimers()` for timeout tests) into HTTP adapters—never rely on `Date.now()` or real wall-clock sleeps in core tests.
- **Adversarial & boundary coverage**: Cover `null`/`undefined`, wrong types, `NaN`/`Infinity`, out-of-range values, non-monotonic timestamps, legacy schema migration, dangerous URL schemes, Proxy traps, storage exceptions, and prototype-pollution keys (`__proto__`, `constructor`, `prototype`).
- **Clean state between tests**: Reset timer/scheduler/analyzer instances, clear `localStorage`, and restore `vi.useRealTimers()` / `vi.unstubAllGlobals()` in `afterEach` alongside `cleanup()` in `src/test/setup.ts`.

## Continuous Integration

`.github/workflows/ci.yml` runs on every `push` to `main` and every `pull_request` using Node.js 22:

1. `npm ci`
2. `npm run typecheck`
3. `npm test`
4. `npm run build`
