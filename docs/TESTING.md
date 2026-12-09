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
   - `analyzer.test.ts`: guard drop debouncing, punch detection & retraction hysteresis, lateral & forward `z` punches, pause/frame-gap resilience, active-time early/late pace & drop-off %, 5+s lulls, scale-invariant head movement variance, positive cues, invalid frame & subnormal resilience.
   - `cueScheduler.test.ts`: category/priority ranking, global (5500ms) & per-issue (12000ms) cooldowns, critical pacing global-cooldown bypass, backwards/NaN timestamps, reset.
   - `voice.test.ts`: all 5 persona presets, persona cue phrasing & fallback, `NoopVoiceAdapter`, `HttpTtsVoiceAdapter` (endpoint validation, payload, timeouts, `stop()` race & concurrent tracking).
   - `summary.test.ts`: `DeterministicSummaryAdapter` (40–65 word spoken script across personas, scorecard metrics, zero-punch/short rounds), `HttpLlmSummaryAdapter` (payload validation, control-char rejection, empty override fallback, deterministic fallback on offline/HTTP error/timeout/invalid JSON).
   - Must pass under BOTH default Vitest (`jsdom`) and `--environment node` (no DOM globals or real wall-clock timers).

2. **Browser Runtime Unit Tests (`src/runtime/__tests__/runtime.test.ts`)**
   - `WebAudioBell`: synchronous gesture unlock, countdown/start/clapper/end tone synthesis, `dispose()`, safe no-op fallback when `AudioContext` is absent.
   - `WebSpeechVoiceAdapter`: synchronous gesture unlock, persona pitch/rate/voice selection, `stop()` promise settling, safe no-op fallback when `speechSynthesis` is absent.
   - `WakeLockManager`: acquisition, `visibilitychange` re-acquisition, full sentinel/document listener cleanup on `release()`/`dispose()`.
   - `RoundRecorder`: MIME selection fallback, chunk collection, `Blob` ObjectURL creation, guaranteed revocation on `dispose()`.
   - `DemoPoseGenerator`: deterministic 33-landmark choreography driving punches, guard drop, and lull through the real `BoxingAnalyzer`.
   - `PoseTracker` & `requestCameraStream` & `drawPoseOverlay`: MediaPipe `PoseLandmarker` wrapper, monotonic timestamp check, init/permission error guidance, canvas overlay drawing.

3. **Vertical Slice UI & Integration Tests (`src/__tests__/App.test.tsx`, `src/__tests__/App.integration.test.tsx`)**
   - Executed in Vitest with `jsdom`, `@testing-library/react`, and `@testing-library/jest-dom`.
   - `App.integration.test.tsx` exercises the complete Demo Mode round lifecycle (`Start Round` -> synchronous audio/speech unlock -> 3s `HANDS UP` countdown -> active punches & live cues -> `Pause`/`Resume` -> `End Round` -> `SummaryModal` scorecard & spoken breakdown -> `Next Round` reset), countdown cancellation, and Replay Mode video `ObjectURL` cleanup—using the REAL `RoundTimer`, `BoxingAnalyzer`, `CueScheduler`, `DeterministicSummaryAdapter`, and `DemoPoseGenerator` without mocking `src/core/`.

## Determinism & Hygiene Rules

- **No core mocking**: Never mock `src/core/` modules when testing core logic or UI integration.
- **Injectable clocks, timers, and browser adapters**: Use `vi.useFakeTimers()` + `vi.advanceTimersByTimeAsync(...)` for rAF/timer integration flows, explicit `timestampMs` in core unit tests, and injectable browser capability factories (`createAudioContext`, `synthesis`, `wakeLockApi`, `createRecorder`, `createLandmarker`, `FetchLike`) at `src/runtime/` boundaries.
- **Adversarial & boundary coverage**: Cover `null`/`undefined`, wrong types, `NaN`/`Infinity`, subnormal durations, out-of-range values, non-monotonic timestamps, legacy schema migration, dangerous URL schemes, Proxy traps, storage exceptions, missing browser APIs, and ObjectURL cleanup.
- **Clean state between tests**: Clear `localStorage` in `beforeEach`, restore `vi.useRealTimers()` / `vi.restoreAllMocks()` / `vi.unstubAllGlobals()` in `afterEach`, and rely on `cleanup()` in `src/test/setup.ts`.

## Continuous Integration

`.github/workflows/ci.yml` runs on every `push` to `main` and every `pull_request` using Node.js 22:

1. `npm ci`
2. `npm run typecheck`
3. `npm test`
4. `npm run build`
