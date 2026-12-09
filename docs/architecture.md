# Boxing Mate Architecture

Boxing Mate is a mobile-first, on-device Progressive Web App (PWA) for real-time boxing coaching during shadowboxing and heavy-bag rounds.

## Two-Loop Architecture

Boxing Mate separates live, sub-second coaching feedback from reflective end-of-round evaluation using two distinct loops:

### Loop 1 — Real-Time Live Coaching Loop (~30 fps, On-Device)

```text
Camera / Demo / Replay
   └─▶ PoseTracker (src/runtime/)
          └─▶ PoseFrame (timestampMs, landmarks)
                 └─▶ BoxingAnalyzer (src/core/analyzer.ts)
                        ├─▶ Telemetry Accumulator (RoundTelemetry)
                        └─▶ CoachingCue candidates
                               └─▶ CueScheduler (src/core/cueScheduler.ts)
                                      └─▶ formatCueForPersona (src/core/voice.ts)
                                             └─▶ VoiceAdapter (src/runtime/)
```

- Runs strictly on-device with zero network round-trips during active rounds.
- MediaPipe Pose Landmarker (`@mediapipe/tasks-vision`) emits normalized 33-point landmarks indexed via `POSE_LANDMARK` (`src/core/types.ts`).
- `RoundTimer` (`src/core/roundTimer.ts`) drives the deterministic round phase (`idle` -> `countdown` (3s) -> `active` <-> `paused` -> `ended`) and emits `countdown_tick`, `round_start`, `warning_30s`, `warning_10s`, and `round_end` events.
- `BoxingAnalyzer` (`src/core/analyzer.ts`) computes guard drops, left/right punch events and pace metrics, inactivity lulls, rolling head movement variance, and candidate cues while accumulating `RoundTelemetry`.
- `CueScheduler` (`src/core/cueScheduler.ts`) enforces category/priority ordering and global/per-issue cooldowns so spoken cues remain crisp and non-overlapping.

### Loop 2 — End-of-Round Cornerman Summary Loop

```text
Round Ended (timer 0:00 or early End Round)
   └─▶ RoundTelemetry + VoicePersonaId
          └─▶ SummaryAdapter (src/core/summary.ts)
                 ├─▶ DeterministicSummaryAdapter (default, offline)
                 └─▶ HttpLlmSummaryAdapter (pluggable LLM API w/ deterministic fallback)
                        └─▶ CornermanSummary (spokenText + RoundScorecard)
                               ├─▶ VoiceAdapter.speak(spokenText)
                               └─▶ End-of-Round Summary Modal UI
```

- Executes once when a round transitions to `'ended'`.
- Consumes accumulated `RoundTelemetry` and returns a `CornermanSummary` containing a 15–25 second (~40–65 word) cornerman script (`spokenText`), strengths, focus improvements, and a structured `RoundScorecard`.
- `HttpLlmSummaryAdapter` validates remote LLM payloads strictly, keeps telemetry metrics authoritative on the scorecard, and falls back seamlessly to `DeterministicSummaryAdapter` when unconfigured, offline, timed out, or malformed.

## Module Boundaries (`core` / `runtime` / `components`)

| Directory | Responsibility | Purity & Environment Rules |
| --- | --- | --- |
| `src/core/` | Domain types, settings migration, round timer, heuristics analyzer, cue scheduler, voice personas/HTTP TTS, summary adapters | **Pure TypeScript only.** Zero imports from `react`, `window`, `document`, MediaPipe runtime, or DOM APIs. Verified under Vitest `--environment node`. |
| `src/runtime/` | Browser I/O adapters: camera & MediaPipe `PoseLandmarker`, Web Speech TTS, Web Audio bell synthesizer, Screen Wake Lock, `MediaRecorder` | Encapsulates browser APIs and user-gesture audio/speech unlocks behind clean interfaces. |
| `src/components/` & `src/App.tsx` | Mobile portrait UI, HUD, camera mirror & overlay canvas, round controls, summary modal | Thin presentation layer wiring `src/runtime/` streams into `src/core/` state and rendering outputs. |

## Core Modules (`src/core/`)

### `src/core/types.ts`
- **Pose representation**: `POSE_LANDMARK`, `PoseLandmark`, `PoseFrame`.
- **Round lifecycle**: `RoundDurationSeconds` (`60 | 120 | 180`), `RoundPhase` (`'idle' | 'countdown' | 'active' | 'paused' | 'ended'`).
- **Coaching & telemetry**: `CueCategory`, `CuePriority`, `CUE_PRIORITY_RANK`, `CoachingCue`, `PunchEvent`, `GuardDropEvent`, `HeadMovementRating`, `RoundTelemetry`, `RoundScorecard`, `CornermanSummary`.
- **Pluggable adapters**:
  - `VoiceAdapter`: `isSupported()`, `unlock()`, `speak(text, options?)`, `stop()`.
  - `SummaryAdapter`: `generateSummary({ telemetry, persona, customEndpoint? })` returning `Promise<CornermanSummary>`.
  - `FetchLike`: minimal DOM-free HTTP signature used by `HttpTtsVoiceAdapter` and `HttpLlmSummaryAdapter`.

### `src/core/roundTimer.ts`
- `RoundTimer`: pure timestamp-injected state machine supporting `60 | 120 | 180`s durations, 3-second hands-up countdown, pause/resume without counting paused time, `endEarly` (canceling `countdown` back to `idle` without `round_end`, or finalizing `active`/`paused` to `ended` with `round_end` and worked `elapsedActiveMs`), and read-only `getSnapshot(nowMs?)`.
- Safely clamps or ignores `NaN`/`Infinity`/negative/non-monotonic timestamps, invalid state transitions, and large tab-background time jumps.

### `src/core/analyzer.ts`
- `BoxingAnalyzer`: processes timestamped `PoseFrame`s while gracefully ignoring invalid, low-visibility, `NaN`, zero-shoulder-width, or out-of-order frames. Tracks active elapsed time independently of wall-clock pauses and frame discontinuities (`dt > maxFrameGapMs` or explicit `notifyPause()`).
- **Guard discipline**: tracks non-punching wrist drops below chin/shoulder threshold over a sustained debounce window (~450ms), recording `GuardDropEvent`s and computing `guardDisciplinePercent` (0–100).
- **Punch detection & pace**: combines shoulder-normalized 3D reach ratio, 3D elbow angle, wrist speed, refractory debouncing, and retraction hysteresis (preventing held extensions from double-counting), computing early vs. late half PPM and `paceDropOffPercent` over active elapsed time.
- **Lull detection**: detects 5+ second gaps in active boxing time without a punch (`lullCount`, `longestLullSeconds`) and emits `'lull'` cues.
- **Head movement**: computes rolling window variance of nose position normalized by shoulder width, classifying `'low' | 'moderate' | 'high'` and flagging static head on the center line.
- **Telemetry**: `getTelemetry(elapsedActiveMs?)` returns a clean JSON-serializable snapshot (safe even on subnormal inputs); `reset()` clears all internal state.

### `src/core/cueScheduler.ts`
- `CueScheduler`: enforces global cooldown (default `5500ms`) and per-issue cooldown (default `12000ms`), ranking candidates by category (`pacing` > `guard` > `lull` > `head_movement` > `positive`) and priority (`CUE_PRIORITY_RANK`).
- Critical pacing warnings (`warning_30s`, `warning_10s`, or `bypassGlobalCooldown: true`) bypass the global cooldown while still respecting their own per-issue cooldown.

### `src/core/voice.ts`
- `VOICE_PERSONAS` & `VOICE_PERSONA_LIST`: pitch, rate, gender hint, and descriptions for all 5 personas (`default_male`, `default_female`, `old_school_cornerman`, `calm_technician`, `custom`).
- `formatCueForPersona(cue, persona)`: formats cues into distinct persona-specific boxing phrasing with fallback to `cue.text`.
- `NoopVoiceAdapter` and `HttpTtsVoiceAdapter` (sanitized endpoint, injectable `fetch`, `AbortController` timeout + `stop()` cancellation).

### `src/core/summary.ts`
- `DeterministicSummaryAdapter`: produces a 15–25s (~40–65 word) persona-flavored spoken breakdown, strengths, 1–2 actionable focuses, and `RoundScorecard` with letter grade.
- `HttpLlmSummaryAdapter`: posts telemetry and persona to an LLM endpoint via injectable `fetch`, strictly validates the JSON response, keeps scorecard metrics authoritative, and falls back to `DeterministicSummaryAdapter` on misconfiguration, network error, HTTP error, timeout, or invalid payload.

### `src/core/settings.ts`
- `SETTINGS_VERSION = 1` with `SETTINGS_STORAGE_KEY = 'boxing-mate:settings'`.
- `migrateSettings(raw: unknown): UserSettings` safely handles `null`/`undefined`, invalid types, legacy v0 shapes (`durationMinutes`, `persona`), prototype-pollution payloads, Proxy traps, and sanitizes `customVoiceEndpoint` (`<= 2048` chars, zero control chars/backslashes/whitespace, no credentials, explicit `http://`/`https://` or same-origin `/` paths).
- `loadSettings(storage?)` and `saveSettings(settings, storage?)` accept a minimal `StorageLike` interface decoupled from DOM `window`.

## PWA Configuration

- `index.html` configures `viewport-fit=cover`, `theme-color`, Apple standalone web app metadata, and links `/manifest.webmanifest` and `/icon.svg`.
- `public/manifest.webmanifest` sets `display: "standalone"`, `orientation: "portrait"`, and vector SVG icons for `"any"` and `"maskable"` purposes.
