# Boxing Mate Architecture

Boxing Mate is a mobile-first, on-device Progressive Web App (PWA) for real-time boxing coaching during shadowboxing and heavy-bag rounds.

## Two-Loop Architecture

Boxing Mate separates live, sub-second coaching feedback from reflective end-of-round evaluation using two distinct loops:

### Loop 1 — Real-Time Live Coaching Loop (~30 fps, On-Device)

```text
Camera / Demo / Replay
   └─▶ PoseTracker / DemoPoseGenerator (src/runtime/)
          └─▶ PoseFrame (timestampMs, landmarks)
                 └─▶ BoxingAnalyzer (src/core/analyzer.ts)
                        ├─▶ Telemetry Accumulator (RoundTelemetry)
                        └─▶ CoachingCue candidates
                               └─▶ CueScheduler (src/core/cueScheduler.ts)
                                      └─▶ formatCueForPersona (src/core/voice.ts)
                                             └─▶ WebSpeechVoiceAdapter / HttpTtsVoiceAdapter
```

- Runs strictly on-device with zero network round-trips during active rounds.
- MediaPipe Pose Landmarker (`@mediapipe/tasks-vision`) or `DemoPoseGenerator` emits normalized 33-point landmarks indexed via `POSE_LANDMARK` (`src/core/types.ts`).
- `RoundTimer` (`src/core/roundTimer.ts`) drives the deterministic round phase (`idle` -> `countdown` (3s) -> `active` <-> `paused` -> `ended`) and emits `countdown_tick`, `round_start`, `warning_30s`, `warning_10s`, and `round_end` events.
- `BoxingAnalyzer` (`src/core/analyzer.ts`) computes guard drops, left/right punch events and pace metrics, inactivity lulls, rolling head movement variance, footwork base/mobility/stance inference (`analyzeFrame` -> `AnalyzerFrameResult` / `processFrame`), and candidate cues while accumulating `RoundTelemetry`.
- `CueScheduler` (`src/core/cueScheduler.ts`) enforces category/priority ordering and global/per-issue cooldowns so spoken cues remain crisp and non-overlapping.
- Canvas rendering (`drawPoseOverlay`, `renderDemoBoxerScene`) runs imperatively in `requestAnimationFrame`; React HUD state commits only when displayed HUD values change (`isHudEqual`), preventing 30fps DOM churn.

### Loop 2 — End-of-Round Cornerman Summary Loop

```text
Round Ended (timer 0:00 or early End Round)
   ├─▶ VoiceAdapter.stop() (silence any in-flight mid-round cue)
   └─▶ RoundTelemetry + VoicePersonaId
          └─▶ SummaryAdapter (src/core/summary.ts)
                 ├─▶ DeterministicSummaryAdapter (default, offline)
                 └─▶ HttpLlmSummaryAdapter (pluggable LLM API w/ deterministic fallback)
                        └─▶ CornermanSummary (concise headline + 1-2 strengths/fixes + RoundScorecard)
                               └─▶ SummaryModal (src/components/SummaryModal.tsx, silent text-only)
```

- Executes once when a round transitions to `'ended'`, immediately silencing any in-flight mid-round cue without auto-speaking the summary (saving TTS capacity for live mid-round coaching).
- Consumes accumulated `RoundTelemetry` and returns a concise, glanceable `CornermanSummary`: crisp 1-line `headline` (`<= 10` words), 1–2 short `strengths` (`<= 14` words each), 1–2 specific `improvements` (`<= 16` words each), a `<= 30`-word `spokenText` schema field, and a structured `RoundScorecard`.
- `App.tsx` defaults `summaryAdapter` to `HttpLlmSummaryAdapter({ endpoint: resolveAppPath('api/summary', import.meta.env.BASE_URL) })` (`/boxingmate/api/summary` by default, keeping `summaryAdapter` injectable for tests). `HttpLlmSummaryAdapter` validates remote LLM payloads strictly, keeps telemetry metrics authoritative on the scorecard, and falls back seamlessly to `DeterministicSummaryAdapter` when offline, unconfigured, timed out, or malformed.

## Module Boundaries (`core` / `runtime` / `components` / `server`)

| Directory | Responsibility | Purity & Environment Rules |
| --- | --- | --- |
| `src/core/` | Domain types, settings migration, base-aware API path resolution, round timer, heuristics analyzer, cue scheduler, voice personas/HTTP TTS, summary adapters | **Pure TypeScript only.** Zero imports from `react`, `window`, `document`, MediaPipe runtime, or DOM APIs. Uses `.js` relative import extensions so both Vite (`bundler`) and Node (`NodeNext`) compile cleanly. Verified under Vitest `--environment node`. |
| `src/runtime/` | Browser I/O adapters: camera & MediaPipe `PoseLandmarker`, `DemoPoseGenerator`, `WebSpeechVoiceAdapter`, `WebAudioBell`, `WakeLockManager`, `RoundRecorder` | Encapsulates browser APIs, gesture audio/speech unlocks, ObjectURL lifecycles, and safe feature-detection fallbacks. |
| `src/components/` & `src/App.tsx` | Mobile portrait UI (`CameraStage`, `SummaryModal`), hand-wrap-friendly controls, HUD, rAF orchestration | Thin presentation layer wiring `src/runtime/` streams into `src/core/` state with full unmount cleanup. |
| `server/` | Zero-dependency Node HTTP server (`config.ts`, `auth.ts`, `voiceProfiles.ts`, `llmSummary.ts`, `tts.ts`, `app.ts`, `index.ts`) | **Node ESM (`NodeNext`) only, zero npm runtime dependencies.** Compiles with shared `src/core/` via `tsconfig.server.json` to `dist-server/`. Never imports browser/DOM modules. |

## Core Modules (`src/core/`)

### `src/core/types.ts`
- **Pose representation**: `POSE_LANDMARK` (upper body plus lower-body `LEFT/RIGHT_KNEE`, `LEFT/RIGHT_ANKLE`, `LEFT/RIGHT_HEEL`, `LEFT/RIGHT_FOOT_INDEX`), `PoseLandmark`, `PoseFrame`.
- **Round lifecycle**: `MIN_ROUND_DURATION_SECONDS` (`10`), `MAX_ROUND_DURATION_SECONDS` (`600`), `ROUND_DURATION_PRESETS_SECONDS` (`[60, 120, 180]`, with backwards-compatible `ROUND_DURATIONS_SECONDS` alias), `RoundDurationSeconds` (`number`), `normalizeRoundDurationSeconds`, `RoundPhase` (`'idle' | 'countdown' | 'active' | 'paused' | 'ended'`).
- **Coaching & telemetry**: `CueCategory` (including `'footwork'`), `CuePriority`, `CUE_PRIORITY_RANK`, `CoachingCue`, `PunchEvent`, `GuardDropEvent`, `HeadMovementRating`, `FootworkRating` (`'untracked' | 'flat' | 'active' | 'sharp'`), `BoxingStance` (`'orthodox' | 'southpaw' | 'switch' | 'unknown'`), `FootworkLiveState` (`'untracked' | 'balanced' | 'crossed' | 'flat'`), `AnalyzerFrameResult`, `DominantGuardDropSide`, `RoundKeyMomentType` (including `'footwork'`), `RoundKeyMoment`, `RoundTelemetry` (including combo bursts, guard-drop context, 3-phase pace curve, post-combo head movement %, optional footwork/stance fields, and up to 6 timestamped `keyMoments`), `RoundScorecard`, `CornermanSummary`.
- **Pluggable adapters**:
  - `VoiceAdapter`: `isSupported()`, `unlock()`, `speak(text, options?)`, `stop()`.
  - `SummaryAdapter`: `generateSummary({ telemetry, persona, customEndpoint? })` returning `Promise<CornermanSummary>`.
  - `FetchLike`: minimal DOM-free HTTP signature used by `HttpTtsVoiceAdapter` and `HttpLlmSummaryAdapter`.

### `src/core/roundTimer.ts`
- `RoundTimer`: pure timestamp-injected state machine supporting customizable `10..600`s durations (rounding/clamping finite inputs cleanly while rejecting `NaN`/`Infinity`/non-numeric back to fallback), 3-second hands-up countdown, conditional `warning_30s` (only when duration `> 30s`) and `warning_10s` (only when duration `> 10s`), pause/resume without counting paused time, `endEarly`, and read-only `getSnapshot(nowMs?)`.
- Safely clamps or ignores `NaN`/`Infinity`/negative/non-monotonic timestamps, invalid state transitions, and large tab-background time jumps.

### `src/core/analyzer.ts`
- `BoxingAnalyzer`: processes timestamped `PoseFrame`s via `analyzeFrame()` (returning `AnalyzerFrameResult`) and `processFrame()` (returning `CoachingCue[]`) while gracefully ignoring invalid, low-visibility, `NaN`, zero-shoulder-width, or out-of-order frames. Tracks active elapsed time independently of wall-clock pauses and frame discontinuities (`dt > maxFrameGapMs` or explicit `notifyPause()`).
- **Guard discipline & context**: calibrates `guardThresholdY` (`Math.max(chinY + 0.24 * shoulderWidth, shoulder.y + 0.16 * shoulderWidth)`) for MediaPipe wrist-at-palm anatomy so a normal high boxing guard isn't falsely flagged while real chest/waist drops debounce (~450ms), classifying `guardDropsWhilePunching` (started within `650ms` of throwing an opposite-hand punch, emitting side-specific `left_guard_drop_punching` / `right_guard_drop_punching` cues) vs. `guardDropsIdle` (`left_guard_drop` / `right_guard_drop`), `dominantGuardDropSide` (`'left' | 'right' | 'both' | 'none'`), and `lateRoundGuardDrops` (final 30% of active round time).
- **Front-facing punch detection, combos, hand balance & 3-phase pace**: detects both classic lateral/3D extended punches (`reachRatio >= 1.05`, `elbowAngleDeg >= 122`, `speedNorm >= 1.35`) and camera-facing straight/hook `-z` thrusts (`wrist.z < shoulder.z - 0.18 * shoulderWidth`, forward `-z` velocity `>= 1.2 * shoulderWidth/s`, `elbowAngleDeg >= 100`) with full retraction hysteresis (`reachRatio <= 0.90` or `wrist.z >= shoulder.z - 0.10 * shoulderWidth`) and refractory debouncing (`180ms`) to prevent double-counting. Groups bursts within `900ms` active elapsed time (never bridging pauses/tracking gaps) into `comboCount`, `longestCombo`, `singleShotRatio`, and `avgComboLength`; emits `combo_flurry` praise (`'positive'`, `'medium'`) on 3+ punch flurries, `single_shots` cues on 4+ consecutive isolated single punches, and `left_heavy` / `right_heavy` hand-imbalance cues (`'lull'`, `'medium'`) once `>= 6` punches are thrown and one hand accounts for `>= 80%` of the last 8 punches; computes early/mid/late 3-phase pace (`openingPacePpm`, `midPacePpm`, `finishPacePpm`) alongside `earlyHalfPpm`, `lateHalfPpm`, and `paceDropOffPercent` (all PPM metrics clamped to `<= 10_000` for ultra-short rounds).
- **Lull detection**: detects 5+ second gaps in active boxing time without a punch (`lullCount`, `longestLullSeconds`) and emits `'lull'` cues.
- **Head movement & post-combo exits**: computes rolling window variance of nose position normalized by shoulder width (`'low' | 'moderate' | 'high'`), tracks `postComboHeadMovementPercent` (% of punch exchanges with noticeable off-centerline movement within `800ms` after the punch/combo, preserving completed windows across `notifyPause()`), and emits `post_combo_head` cues when frozen after punching.
- **Footwork & stance analysis**: gated strictly on visible `LEFT_ANKLE` & `RIGHT_ANKLE` (`visibility >= 0.45`, skipping cleanly when cropped waist-up and tracking `footworkTrackedPercent`; normalizing `stanceBalancePercent: 100`, `crossedFeetCount: 0`, `flatFootedCount: 0`, `detectedStance: 'unknown'`, and omitting `footwork` moments whenever `< 15%` or `< 5` frames):
  - **Base balance & crossed feet**: normalizes horizontal ankle spread by `shoulderWidth` and detects crossover relative to hip/shoulder orientation (works for mirrored or unmirrored frames), debounced `>= 400ms` of active time (reset on pause/gap) to emit `crossed_feet` cues, increment `crossedFeetCount`, add `footwork` `keyMoments`, and compute `stanceBalancePercent`.
  - **Mobility & flat-footed detection**: maintains a ~4.5s active rolling window (immune to upper-body shoulder rotation during punches, folding partial mobility segments before clearing on pause/tracking/untracked gaps) to emit cooldown-gated `flat_footed` cues, increment `flatFootedCount`, and classify `footworkRating` (`'untracked' | 'flat' | 'active' | 'sharp'`).
  - **Stance inference**: evaluates ankle depth (`z`) stagger to classify `detectedStance` (`'orthodox' | 'southpaw' | 'switch' | 'unknown'`).
  - **Live HUD state**: exposes `footworkState` (`'untracked' | 'balanced' | 'crossed' | 'flat'`) on `AnalyzerFrameResult` and `getFootworkState()`.
- **Key moments & telemetry**: `getTelemetry(elapsedActiveMs?)` returns a clean JSON-serializable snapshot with up to 6 chronological, deduplicated `keyMoments` (`'flurry' | 'lull' | 'guard_habit' | 'strong_finish' | 'static_head' | 'footwork'`); `reset()` clears all internal state.

### `src/core/cueScheduler.ts`
- `CueScheduler`: enforces global cooldown (default `5500ms`), per-issue cooldown (default `12000ms`), and configurable `perCategoryCooldownMs` anti-monopoly cooldowns (default `{ guard: 12_000 }`, preventing left/right guard drops from starving footwork, head movement, hand-imbalance, combo, and pace cues), ranking candidates by category (`pacing` `100` > `guard` `80` > `footwork` `65` > `lull` `60` > `head_movement` `50` > `positive` `20`) and priority (`CUE_PRIORITY_RANK`).
- Critical pacing warnings (`warning_30s`, `warning_10s`, or `bypassGlobalCooldown: true`) bypass both global and category cooldowns while still respecting their own per-issue cooldown.

### `src/core/voice.ts`
- `VOICE_PERSONAS` & `VOICE_PERSONA_LIST`: 7 expressive archetypes (`default_male` "Championship Hype", `default_female` "Iron Viper", `old_school_cornerman` "Philly Cornerman", `calm_technician` "Ring Professor", `drill_sergeant` "No-Mercy Drill", `zen_counterpuncher` "Flow Counterpuncher", `custom` "Custom Voice") with pitch/rate tuning, `ttsInstructions` (for OpenAI `gpt-4o-mini-tts`), and `elevenLabsSettings` (`stability`, `similarityBoost`, `style`, `useSpeakerBoost`).
- `formatCueForPersona(cue, persona)`: formats all 17 live cue keys (`left_guard_drop`, `right_guard_drop`, `left_guard_drop_punching`, `right_guard_drop_punching`, `guard_drop_punching`, `left_heavy`, `right_heavy`, `combo_flurry`, `single_shots`, `post_combo_head`, `static_head`, `crossed_feet`, `flat_footed`, `inactivity_lull`, `good_rhythm`, `warning_30s`, `warning_10s`) using curated 3-variation pools per persona (every template `<= 160` chars for high server TTS LRU cache hit rates) selected deterministically from `cue.id`'s numeric suffix, with clean fallback to `cue.text`.
- `getPrimaryPersonaCuePhrases(persona = 'custom')`: exports the primary (index 0) phrase for every core live cue key so server-side voice-profile pre-warming (`POST /api/voices/:id/prewarm`) stays strictly in sync with live coaching strings.
- `NoopVoiceAdapter` and `HttpTtsVoiceAdapter` (sanitized endpoint, injectable `fetch`, `AbortController` timeout + `stop()` cancellation).

### `src/core/summary.ts`
- `DeterministicSummaryAdapter`: produces ultra-concise, scannable, anti-cliché cornerman feedback (`headline <= 10` words, 1–2 `strengths <= 14` words each, 1–2 drillable `improvements <= 16` words each, and `<= 30`-word persona-flavored `spokenText` for schema backwards compatibility) using guard-drop context (naming exact counter risks), combo vs. single-shot rhythm, 3-phase pace shifts, post-combo head exit %, and footwork & stance drills (when `footworkRating !== 'untracked'`, never inventing footwork critique when feet were out of frame) alongside the structured `RoundScorecard` (defaulting legacy payloads gracefully to `'untracked'` / `100%` / `'unknown'`).
- `HttpLlmSummaryAdapter`: posts telemetry and persona to an LLM endpoint via injectable `fetch`, strictly validates the JSON response, keeps scorecard metrics authoritative, and falls back to `DeterministicSummaryAdapter` on misconfiguration, network error, HTTP error, timeout, or invalid payload.

### `src/core/settings.ts`
- `SETTINGS_VERSION = 1` with `SETTINGS_STORAGE_KEY = 'boxing-mate:settings'`.
- `migrateSettings(raw: unknown): UserSettings` safely validates/clamps `roundDurationSeconds` to integer `10..600` (rejecting `NaN`/`Infinity`/non-numeric back to `180`, while preserving legacy v0 `durationMinutes` `1|2|3` migration), handles `null`/`undefined`, invalid types, `voiceBackend`, prototype-pollution payloads, Proxy traps, and sanitizes `customVoiceEndpoint`.
- `loadSettings(storage?)` and `saveSettings(settings, storage?)` accept a minimal `StorageLike` interface decoupled from DOM `window`.

### `src/core/apiPath.ts`
- Pure, DOM/Vite-free helper exporting `DEFAULT_APP_BASE_URL` (`'/boxingmate/'`), `normalizeBaseUrl(baseUrl?)`, and `resolveAppPath(relativePath, baseUrl = '/boxingmate/')`: normalizes leading/trailing slashes (`resolveAppPath('api/summary', '/boxingmate/') === '/boxingmate/api/summary'`, `resolveAppPath('/api/tts', '/') === '/api/tts'`) while enforcing `/^[a-zA-Z0-9._-]+$/` base segments and rejecting `:`, `%`, `\`, whitespace, control characters, and `.`/`..` or `%2e`/`%2f`/`%5c` traversal tokens.

## Browser Runtime (`src/runtime/`)

- `src/runtime/webAudioBell.ts`: `WebAudioBell` synthesizes countdown beeps, harmonic ring bells (`ringRoundStart`, `ringRoundEnd`), and the 10-second wooden clapper (`playTenSecondClapper`), with synchronous user-gesture unlock and safe no-op fallback if `AudioContext` is absent.
- `src/runtime/webSpeechVoice.ts`: `WebSpeechVoiceAdapter` wraps `window.speechSynthesis` behind `VoiceAdapter`, exports `selectVoiceForPersona` ranking `Natural`/`Neural`/`Google`/`Enhanced`/`Premium`/`Siri` voices ahead of robotic defaults while matching persona gender hints and pitch/rate tuning across all 7 personas, and unlocks speech synchronously inside the Start Round tap.
- `src/runtime/hybridVoice.ts`: `HybridVoiceAdapter` bridges `HttpTtsVoiceAdapter` (defaulting to base-aware `/boxingmate/api/tts` via `resolveAppPath('api/tts', import.meta.env.BASE_URL)` in `'auto'`, or `customVoiceEndpoint` when `'custom'` backend or `'auto'` + `'custom'` persona, while keeping `endpoint` injectable for tests) -> Web Audio API (`AudioContext.decodeAudioData` + `AudioBufferSourceNode`) with synchronous dual gesture `unlock()`, monotonic `playbackGeneration` cancellation across `fetch`/`decodeAudioData`/active playback, automatic fallback to `WebSpeechVoiceAdapter` (`503`/network/timeout/decode error or `'browser'` mode), and `dispose()` cleanup.
- `src/runtime/wakeLock.ts`: `WakeLockManager` acquires `'screen'` wake locks during active rounds with `requestEpoch` isolation (releasing stale/superseded sentinels immediately), automatically re-acquires on `visibilitychange`, and cleans up all sentinel/document listeners on `release()`/`dispose()`.
- `src/runtime/recorder.ts`: `RoundRecorder` wraps `MediaRecorder` with MIME fallback, enforces a bounded stop timeout (`stopTimeoutMs`), settles pending `stop()` calls on `revoke()`/`dispose()`, and guarantees `URL.revokeObjectURL` cleanup.
- `src/runtime/demoPoseGenerator.ts`: `DemoPoseGenerator` produces deterministic 33-landmark shadowboxing frames (jabs, crosses, head slips, guard drop, bouncing orthodox stance with lateral footwork and a brief crossed-feet window, and inactivity lull) plus `renderDemoBoxerScene` canvas visualization including lower-body legs.
- `src/runtime/poseTracker.ts`: `PoseTracker` wraps `@mediapipe/tasks-vision` `PoseLandmarker` (`runningMode: 'VIDEO'`, `numPoses: 1`, GPU->CPU fallback), exports `requestCameraStream` with permission/device fallback guidance, and `drawPoseOverlay` for mirrored canvas upper-body and subtle lower-body (`hip -> knee -> ankle` + ankle base line) skeleton rendering when visible.

## Mobile-First UI (`src/components/`, `src/App.tsx`, `src/index.css`)

- **Palette & Typography**: Matte obsidian (`#0b0d10`), elevated charcoal (`#12161c`), chalk white (`#f4f6f8`), boxing crimson (`#e11d48`), amber (`#f59e0b`), emerald (`#10b981`), with `tabular-nums` on round clock and telemetry metrics.
- **Customizable Round Time & Plain-English Voice Settings (`src/App.tsx`)**: Quick `1:00` / `2:00` / `3:00` presets plus hand-wrap-friendly **Min (0–10)** and **Sec (00–55)** selectors clamped to `0:10`–`10:00` (`10..600`s); **Voice Quality Status Card** explaining active HD/Local/Custom/Basic voice engines and LLM summary mode in plain English; prominent **Voice Coach** (all 7 personas + style description + **Test Voice**); and a collapsible `<details>` **Advanced Audio** section containing `Voice Engine Override` and `Custom TTS Endpoint`.
- **`CameraStage` (`src/components/CameraStage.tsx`)**: Camera / Demo / Replay source mode switcher, mirrored video + canvas overlay, 3s `HANDS UP` countdown overlay, live HUD (including idempotent **Footwork** pill: `BASE OK` / `FEET CROSSED` / `MOVE FEET` / `FEET OUT OF FRAME`), coaching cue banner, and fallback Demo Mode button on camera/model error.
- **`SummaryModal` (`src/components/SummaryModal.tsx`)**: Silent, text-only accessible dialog designed for a 3-second glance between rounds—displays a crisp 1-line headline + grade badge, compact scorecard strip (`Worked`, `Punches (L / R)`, `Guard`, `Pace & Head`, and **Footwork** rating + stance balance % + stance or `"Feet out of frame"`), 1–2 short strength bullets & 1–2 specific next-round fixes, optional video download, and large 56px `Next Round` / `Done` actions.

## PWA Configuration

- `index.html` configures `viewport-fit=cover`, `theme-color` (`#0b0d10`), Apple standalone web app metadata, and links `%BASE_URL%manifest.webmanifest` and `%BASE_URL%icon.svg` (emitting `/boxingmate/manifest.webmanifest`, `/boxingmate/icon.svg`, and `/boxingmate/assets/...` in `dist/index.html` under default `base: '/boxingmate/'`, or `/manifest.webmanifest`, `/icon.svg`, and `/assets/...` under `VITE_BASE_PATH=/`).
- `public/manifest.webmanifest` uses base-independent relative W3C Manifest URLs (`"start_url": "./"`, `"scope": "./"`, `"src": "icon.svg"`), `"display": "standalone"`, and `"orientation": "portrait"` so both `/boxingmate/` and `VITE_BASE_PATH=/` builds resolve cleanly relative to `<link rel="manifest">`.

## Server & Mac mini Tailscale Deployment (`server/`)

### Canonical Port, Base Path & Vite Tailscale Proxy (`vite.config.ts`)
- Canonical port **`5852`** is derived deterministically from `1024 + (sha256('boxing-mate').readUInt16BE(0) % 8976)` (with **`5853`** used by the local dev API proxy when `BOXING_MATE_API_DEV=1`).
- `vite.config.ts` exports and sets `base` defaulting to `'/boxingmate/'` (overrideable via `VITE_BASE_PATH`, normalized via `normalizeBaseUrl`), defaults both `server` and `preview` to `127.0.0.1:5852` (`strictPort: true`, `allowedHosts: ['.ts.net']`), proxies BOTH `${base}api` (rewriting the base prefix so the API server receives `/api/...`) AND `/api` to `VITE_API_PROXY_TARGET` (`http://127.0.0.1:5853`), and registers `tailscaleStrippedPathPlugin` (`configureServer` + `configurePreviewServer`) so Tailscale-stripped requests (`/`, `/@vite/client`, `/src/...`, `/assets/...`, `/manifest.webmanifest`, `/icon.svg`) and bare `/boxingmate` (no trailing slash) serve `200 OK` with zero `302` redirect loops or `404`s.

### Zero-Dependency Node HTTP Server (`server/`)
- Compiled cleanly alongside shared `src/core/` via `tsconfig.server.json` (`ES2022` / `NodeNext` strict ESM) into `dist-server/`.
- **`server/config.ts`**: Minimal, dependency-free `.env` parser (strips optional UTF-8 BOM, ignores comments/blank lines, strips surrounding quotes, skips prototype-unsafe keys, never overwrites existing `process.env`) and typed `ServerConfig` (`host`, `port` validated in `1..65535` falling back to `5852`/`5853`, `basePath` from `BASE_PATH` defaulting to `'/boxingmate'` with `'/'` -> `''` and rejecting `:`, `%`, control chars, `.`/`..`, `\\`, `//`, and non-`[a-zA-Z0-9._-]` segments, `distDir`, LLM provider config, TTS provider config for `auto` (`local` -> `elevenlabs` -> `openai` -> `none`), ElevenLabs voice IDs, OpenAI TTS voices, strictly validated `LOCAL_TTS_URL`, `ttsTimeoutMs`, optional `accessPin` from `BOXING_MATE_PIN` requiring `4..256` chars without control chars, persistent `dataDir` from `BOXING_MATE_DATA_DIR` defaulting to `./data`, strictly validated `localVoiceCloneUrl` from `LOCAL_VOICE_CLONE_URL`, optional `localVoiceCloneApiKey`, and `voiceCloneTimeoutMs` defaulting to `20_000`ms clamped to `<= 120_000`ms).
- **`server/auth.ts`**: Constant-time PIN verification (`verifyPinConstantTime`) hashing both expected and supplied values with SHA-256 before `crypto.timingSafeEqual` so differing lengths never leak timing. Includes `PinRateLimiter` (bounded in-memory per-IP map, max `1024` IPs, `10` failures per `5`-minute window returning `429 Too Many Requests` + `Retry-After`) using the direct TCP peer address (`getClientIp`, deliberately ignoring spoofable `X-Forwarded-For` headers) and rejecting duplicate `X-Boxing-Mate-Pin` headers.
- **`server/voiceProfiles.ts`**: Persistent `VoiceProfileStore` storing metadata atomically (`temp + rename` serialized via an in-process write queue) in `<dataDir>/voices/profiles.json`, reference samples in `<dataDir>/voices/<id>/sample.<ext>` (`webm` | `wav` | `mp3` | `m4a` | `ogg`), and bounded short-cue disk cache clips (`<= 160` chars, max `128` clips per profile, max `5 MB` per clip) in `<dataDir>/tts-cache/<profileId>/<sha256(text)>.{bin,json}`. Enforces strict profile IDs (`/^vp_[a-f0-9]{16}$/`), `consent === true`, trimmed `1..40` char name without control chars, allowlisted MIME types (stripping `; codecs=...`), strict base64 decoding (`1 KB .. 10 MB`), optional `durationSeconds` (`1..120`), and a `12`-profile cap (`409 Conflict`). `deleteProfile(id)` removes metadata, sample directory, AND disk cache directory cleanly; `writeCachedClip` re-checks profile existence to prevent orphaned writes during concurrent deletion.
- **`server/llmSummary.ts`**: Calls **Gemini Flash** (`POST https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent` with key in `x-goog-api-key` header — never in query string) or **OpenAI** (`POST https://api.openai.com/v1/chat/completions` with `Authorization: Bearer ...`) using an injectable `fetch` and `AbortController` bounded timeout. Sends enriched telemetry (`rhythmAndCombos`, `paceCurve`, `defenseAndHeadMovement`, `footworkAndStance`, `keyMoments`) alongside anti-cliché coaching rules requiring ultra-concise, scannable feedback (`headline <= 8 words`, 1–2 `strengths <= 12 words` each, 1–2 `improvements <= 14 words` each, `spokenText <= 28 words`), exact counter risks, and concrete numbers without inventing footwork critique when `footworkRating === 'untracked'`. Strictly validates JSON responses (rejects ASCII control characters `[\u0000-\u001F\u007F]`, enforces length bounds and 2-bullet caps), preserves the authoritative scorecard from `DeterministicSummaryAdapter`, and falls back seamlessly to `DeterministicSummaryAdapter` whenever unconfigured, timed out, non-2xx, or malformed.
- **`server/tts.ts`**: `synthesizeServerSpeech` routes standard TTS synthesis to **ElevenLabs** (`/v1/text-to-speech/<voiceId>` with `xi-api-key`, curated per-persona voice IDs, and persona `voice_settings`), **OpenAI TTS** (`/v1/audio/speech` with `gpt-4o-mini-tts` persona `instructions` + expressive default voices `ash`/`coral`/`onyx`/`sage`/`fable`/`ballad`/`alloy`), or **Local Mac mini TTS** (`LOCAL_TTS_URL`, e.g., optional Docker Compose `kokoro` profile). When `voiceProfileId` is supplied, checks in-memory LRU -> persistent disk cue cache (`HIT`), returning `503` if `LOCAL_VOICE_CLONE_URL` is unset, or POSTs `{ text, persona, voiceProfileId, sampleBase64, sampleMimeType, sampleFileName }` (optional Bearer `LOCAL_VOICE_CLONE_API_KEY`, `voiceCloneTimeoutMs` abort timeout, `validateAudioContentType`, `5 MB` cap) and persists short cues (`<= 160` chars) to disk + LRU (`MISS`, or `BYPASS` for `> 160` chars). `prewarmVoiceProfile` sequentially pre-synthesizes all primary `'custom'` live cues from `getPrimaryPersonaCuePhrases('custom')` (skipping disk cache hits) and updates `prewarmedCount`. `TtsAudioCache` (`MAX_CACHE_ENTRIES = 128`, `MAX_CACHE_BYTES = 16 * 1024 * 1024`) also exposes `deleteByPrefix` so deleting a voice profile evicts in-memory cached audio immediately.
- **`server/app.ts` & `server/index.ts`**: Exports `createBoxingMateServer(options)` and `stripServerBasePath(pathname, basePath)` returning an `http.Server`:
  - **Dual Prefixed + Tailscale-Stripped Routing (Zero Redirect Loops)**: `tailscale funnel --bg --set-path /boxingmate 5852` strips `/boxingmate` before forwarding to `127.0.0.1:5852`, whereas direct localhost access (`http://127.0.0.1:5852/boxingmate/...`) preserves it. The server NEVER redirects `/` to `/boxingmate/`; instead `stripServerBasePath` maps exact segment matches (`pathname === basePath` -> `'/'`, `pathname.startsWith(basePath + '/')` -> `pathname.slice(basePath.length)`) while ignoring partial segment prefixes like `/boxingmate-other/...` and seamlessly handling already-stripped paths (`/`, `/api/*`, `/assets/*`).
  - Rejects non-origin, protocol-relative `//` (both before and after `basePath` stripping), NUL-byte (`400`), and raw/decoded `..` / `%2e%2e` traversal (`403`) request targets before routing.
  - `GET /api/health` and `GET /boxingmate/api/health` (always public) -> `{ ok: true, port, basePath, llm: { configured, provider }, tts: { configured, provider }, pinRequired, voiceCloning: { configured, provider } }` (never exposes API keys, PIN, or credentialed/internal URLs; preserves `Dockerfile` `HEALTHCHECK`).
  - `POST /api/auth/verify` -> checks `X-Boxing-Mate-Pin` header or JSON `{ pin }` (up to `4 KB`), returning `200 { ok: true, pinRequired }` when valid or open, `401` on wrong/missing PIN, `429` + `Retry-After` when rate-limited.
  - When `BOXING_MATE_PIN` is configured, `POST /api/summary`, `POST /api/tts`, `GET /api/voices`, `POST /api/voices`, `DELETE /api/voices/:id`, and `POST /api/voices/:id/prewarm` require a valid `X-Boxing-Mate-Pin` header (`401` / `429`) before reading request bodies.
  - `POST /api/summary` -> enforces `64 * 1024` byte max body (`413` with safe stream draining), validates schema/telemetry, returns `200` `CornermanSummary`.
  - `POST /api/tts` -> enforces `16 * 1024` byte max body (`413`), rejects invalid JSON/control chars/`text > 1200`/invalid `persona`/invalid `voiceProfileId` (`400`), returns `404` for unknown `voiceProfileId`, `503` when unconfigured, `504` on timeout, `502` on upstream failure, or `200` raw audio bytes (`Cache-Control: no-store`, `X-TTS-Provider`, `X-TTS-Cache: HIT | MISS | BYPASS`).
  - `GET /api/voices` -> returns `{ voices }` public metadata only (zero filesystem paths or internal extensions).
  - `POST /api/voices` -> enforces `14 MB + 64 KB` max body (`413`), strict validation (`400`/`413`), `12`-profile cap (`409`), returns `201 { voice }`.
  - `DELETE /api/voices/:id` -> validates strict profile ID (`400`/`403`), removes metadata, sample, disk cache, and LRU entries (`404` if missing), returns `200 { ok: true, id }`.
  - `POST /api/voices/:id/prewarm` -> validates strict profile ID (`400`/`403`), returns `404` if missing, `503` if `LOCAL_VOICE_CLONE_URL` is unset, `504`/`502` on upstream timeout/failure, or `200 { ok: true, profileId, synthesized, cached, total }`.
  - Hardened static serving for `dist/` on `GET`/`HEAD` with strict path-traversal & symlink escape checks (`realpath` containment inside `distRoot`), proper MIME types (`.html`, `.js`, `.css`, `.svg`, `.webmanifest`, `.json`, `.wasm`, etc.), immutable caching on `/assets/` (including `/boxingmate/assets/`), SPA fallback to `index.html` for navigation routes, `404` for unknown `/api/*` routes, and `405` for unsupported methods.

### Running on Mac mini + Tailscale Funnel

- **Docker Compose (Primary One-Command Startup — `Dockerfile`, `.dockerignore`, `docker-compose.yml`)**:
  - Clone into `~/projects`, optionally copy `.env.example` to `.env`, and run:
    ```bash
    mkdir -p ~/projects && cd ~/projects
    git clone https://github.com/sweetestsj/boxing-mate.git
    cd boxing-mate
    docker compose up -d --build
    tailscale funnel --bg --set-path /boxingmate 5852
    ```
  - Multi-stage `Dockerfile`: `builder` (`node:22-alpine`, `npm ci`, `npm run build`) compiles `dist/` and `dist-server/`; `runtime` (`node:22-alpine`, `ENV NODE_ENV=production HOST=0.0.0.0 PORT=5852`, non-root `USER node`, zero runtime `node_modules`) copies only `package.json`, `dist/`, and `dist-server/` with `--chown=node:node`, creates `/app/data` owned by `node:node`, and defines a `/api/health` `HEALTHCHECK`.
  - `.dockerignore` excludes `.git`, `.gitignore`, `.env*`, `node_modules`, `dist`, `dist-server`, `coverage`, `*.log`, `*.tsbuildinfo`, `.DS_Store`, and `data` so secrets and runtime voice data are never baked into image layers.
  - `docker-compose.yml` defines the default `boxing-mate` service (`docker compose up -d --build`) binding `127.0.0.1:5852:5852`, mounting `./data:/app/data` with `BOXING_MATE_DATA_DIR=/app/data`, `restart: unless-stopped`, optional `env_file: [{ path: .env, required: false }]`, `HOST=0.0.0.0` / `PORT=5852` container overrides, and `extra_hosts: ["host.docker.internal:host-gateway"]` so `LOCAL_TTS_URL` and `LOCAL_VOICE_CLONE_URL` reach Mac mini host servers.
  - Optional `scripts/mac-voice-clone-server.py`: self-contained Python 3 HTTP runner (`127.0.0.1:8890/synthesize`, `GET /health`) supporting `chatterbox`, `mlx-audio`, and `f5-tts` zero-shot cloning backends with optional Bearer `LOCAL_VOICE_CLONE_API_KEY`.
  - Optional `dev` profile (`boxing-mate-api-dev` on internal `5853` mounting `./data:/app/data` + `boxing-mate-web-dev` on `127.0.0.1:5852:5852`): run `docker compose --profile dev up boxing-mate-web-dev` (after stopping `boxing-mate`) for Vite HMR live dev behind `tailscale funnel --bg --set-path /boxingmate 5852`.
- **Mac mini Colima Auto-Deploy (`scripts/mac-auto-deploy.sh`, `scripts/install-mac-autodeploy.sh`)**:
  - `scripts/mac-auto-deploy.sh` (macOS bash 3.2 compatible, launchd-safe `PATH`): exits `0` gracefully when the repo/Docker/Colima isn't ready or on transient `git fetch` errors, strictly validates `BOXING_MATE_BRANCH` (rejecting empty, flag-like, `refs/*`, invalid chars, and `git check-ref-format --branch` failures), canonicalizes relative `BOXING_MATE_LOCK_DIR` before `cd`, prevents overlapping 60s ticks via a POSIX `mkdir` lock directory with stale dead-PID recovery and immediate `INT`/`TERM` (`130`/`143`) + `EXIT` lock cleanup, fetches via explicit `refs/heads/<branch>:refs/remotes/origin/<branch>` refspec, compares `HEAD` vs `refs/remotes/origin/<branch>`, and on updates runs `git pull --ff-only origin <branch>` + `docker compose up -d --build --force-recreate` with ISO-timestamped SHA logging.
  - `scripts/install-mac-autodeploy.sh`: resolves relative `BOXING_MATE_REPO_DIR` to an absolute path, idempotently installs `~/Library/LaunchAgents/com.boxing-mate.autodeploy.plist` (`RunAtLoad = true`, `StartInterval = 60`, `BOXING_MATE_REPO_DIR` in `EnvironmentVariables`, XML-escaped paths, logs at `~/Library/Logs/boxing-mate-autodeploy.log`) via `launchctl bootout` + `launchctl bootstrap`, and supports `--uninstall` to `bootout` and remove the `.plist`.
- **Native Option B (Vite HMR + API Proxy)**:
  1. `npm run dev:server` (builds `dist-server/` and starts API server on `127.0.0.1:5853`)
  2. `npm run dev` (starts Vite on `127.0.0.1:5852` at `/boxingmate/`, proxying `/boxingmate/api` and `/api` to `:5853`)
  3. `tailscale funnel --bg --set-path /boxingmate 5852`
- **Native Production (Single Process)**:
  1. `npm run build` (runs dual `typecheck`, `vite build`, and `build:server`)
  2. `npm start` (serves `dist/` + `/api/*` at both `/boxingmate/*` and stripped `/*` on `127.0.0.1:5852`)
  3. `tailscale funnel --bg --set-path /boxingmate 5852`


