# Boxing Mate Architecture

Boxing Mate is a mobile-first, on-device Progressive Web App (PWA) for real-time boxing coaching during shadowboxing and heavy-bag rounds.

## Two-Loop Architecture

Boxing Mate separates live, sub-second coaching feedback from reflective end-of-round evaluation using two distinct loops:

### Loop 1 — Real-Time Live Coaching Loop (~30 fps, On-Device)

```text
Camera / Demo / Replay
   └─▶ PoseTracker (src/runtime/)
          └─▶ PoseFrame (timestampMs, landmarks)
                 └─▶ Boxing Heuristics Analyzer (src/core/)
                        ├─▶ Telemetry Accumulator (RoundTelemetry)
                        └─▶ CoachingCue candidates
                               └─▶ Priority & Cooldown CueScheduler (src/core/)
                                      └─▶ VoiceAdapter (src/runtime/)
```

- Runs strictly on-device with zero network round-trips during active rounds.
- MediaPipe Pose Landmarker (`@mediapipe/tasks-vision`) emits normalized 33-point landmarks indexed via `POSE_LANDMARK` (`src/core/types.ts`).
- Pure heuristics compute guard drops, left/right punch events and work rate, inactivity lulls, rolling head movement variance, and round pacing cues while accumulating `RoundTelemetry`.
- A deterministic cue scheduler enforces priority ordering (`CUE_PRIORITY_RANK`) and global/per-issue cooldowns so spoken cues remain crisp and non-overlapping.

### Loop 2 — End-of-Round Cornerman Summary Loop

```text
Round Ended (timer 0:00 or early End Round)
   └─▶ RoundTelemetry + VoicePersonaId
          └─▶ SummaryAdapter (src/core/)
                 ├─▶ DeterministicSummaryAdapter (default, offline)
                 └─▶ Optional LLM SummaryAdapter (pluggable)
                        └─▶ CornermanSummary (spokenText + RoundScorecard)
                               ├─▶ VoiceAdapter.speak(spokenText)
                               └─▶ End-of-Round Summary Modal UI
```

- Executes once when a round transitions to `'ended'`.
- Consumes accumulated `RoundTelemetry` and returns a `CornermanSummary` containing a 15–25 second cornerman script (`spokenText`), strengths, focus improvements, and a structured `RoundScorecard`.
- The `SummaryAdapter` interface is asynchronous (`Promise<CornermanSummary>`) so remote LLM-backed adapters can be swapped in without changing the UI or telemetry contract.

## Module Boundaries (`core` / `runtime` / `components`)

| Directory | Responsibility | Purity & Environment Rules |
| --- | --- | --- |
| `src/core/` | Domain types, settings migration, heuristics analyzer, cue scheduler, round timer state machine, voice personas, summary generation | **Pure TypeScript only.** Zero imports from `react`, `window`, `document`, MediaPipe runtime, or Web APIs. Time and storage are injected. |
| `src/runtime/` | Browser I/O adapters: camera & MediaPipe `PoseLandmarker`, Web Speech TTS, Web Audio bell synthesizer, Screen Wake Lock, `MediaRecorder` | Encapsulates browser APIs and user-gesture audio/speech unlocks behind clean interfaces. |
| `src/components/` & `src/App.tsx` | Mobile portrait UI, HUD, camera mirror & overlay canvas, round controls, summary modal | Thin presentation layer wiring `src/runtime/` streams into `src/core/` state and rendering outputs. |

## Core Types & Adapter Interfaces (`src/core/types.ts`)

- **Pose representation**: `POSE_LANDMARK`, `PoseLandmark`, `PoseFrame`.
- **Round lifecycle**: `RoundDurationSeconds` (`60 | 120 | 180`), `RoundPhase` (`'idle' | 'countdown' | 'active' | 'paused' | 'ended'`).
- **Coaching & telemetry**: `CueCategory`, `CuePriority`, `CoachingCue`, `PunchEvent`, `GuardDropEvent`, `HeadMovementRating`, `RoundTelemetry`.
- **Pluggable adapters**:
  - `VoiceAdapter`: `isSupported()`, `unlock()`, `speak(text, options?)`, `stop()`.
  - `SummaryAdapter`: `generateSummary({ telemetry, persona })` returning `Promise<CornermanSummary>`.

## Settings Schema & Migration (`src/core/settings.ts`)

- `SETTINGS_VERSION = 1` with `SETTINGS_STORAGE_KEY = 'boxing-mate:settings'`.
- `UserSettings` stores `version`, `roundDurationSeconds`, `voicePersona`, `customVoiceEndpoint`, `showPoseOverlay`, `recordRound`, `demoMode`, and `voiceEnabled`.
- `migrateSettings(raw: unknown): UserSettings` is pure and exception-safe:
  - Rejects non-record values (`null`, primitives, arrays, `Date`) and returns a fresh copy of `DEFAULT_SETTINGS`.
  - Migrates legacy v0 keys (`durationMinutes: 1 | 2 | 3` -> `60 | 120 | 180`, `persona` -> `voicePersona`) when v1 keys are absent or legacy `version` is `0`/`undefined`.
  - Validates durations strictly (`Number.isFinite` and `60 | 120 | 180`), personas against `VOICE_PERSONA_IDS`, booleans strictly (`typeof === 'boolean'`), and `customVoiceEndpoint` against bounded length (`<= 2048`), zero ASCII control chars/backslashes/whitespace, no embedded credentials, explicit `http://` / `https://` URLs, or same-origin relative `/` paths verified via WHATWG `URL`.
  - Constructs a fresh object from allowlisted keys via `Object.prototype.hasOwnProperty.call` inside per-property guarded reads so prototype-pollution payloads (`__proto__`, `constructor`, `prototype`), throwing getters, and throwing `Proxy` traps isolate failures to individual fields without throwing or mutating `Object.prototype`.
- `loadSettings(storage?)` and `saveSettings(settings, storage?)` accept a minimal `StorageLike` interface so core logic remains testable without DOM `window`.

## PWA Configuration

- `index.html` configures `viewport-fit=cover`, `theme-color`, Apple standalone web app metadata, and links `/manifest.webmanifest` and `/icon.svg`.
- `public/manifest.webmanifest` sets `display: "standalone"`, `orientation: "portrait"`, and vector SVG icons for `"any"` and `"maskable"` purposes.
