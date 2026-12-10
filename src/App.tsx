import { useCallback, useEffect, useRef, useState } from 'react';
import { BoxingAnalyzer } from './core/analyzer';
import { CueScheduler } from './core/cueScheduler';
import { RoundTimer, type RoundTimerEvent } from './core/roundTimer';
import {
  loadSettings,
  sanitizeCustomVoiceEndpoint,
  saveSettings,
  type UserSettings,
} from './core/settings';
import {
  DeterministicSummaryAdapter,
  HttpLlmSummaryAdapter,
} from './core/summary';
import {
  MAX_ROUND_DURATION_SECONDS,
  MIN_ROUND_DURATION_SECONDS,
  ROUND_DURATION_PRESETS_SECONDS,
  VOICE_BACKENDS,
  normalizeRoundDurationSeconds,
  type CoachingCue,
  type CornermanSummary,
  type FootworkLiveState,
  type PoseFrame,
  type RoundDurationSeconds,
  type RoundPhase,
  type SummaryAdapter,
  type VoiceAdapter,
  type VoiceBackend,
  type VoicePersonaId,
} from './core/types';
import {
  NoopVoiceAdapter,
  VOICE_PERSONAS,
  VOICE_PERSONA_LIST,
  formatCueForPersona,
} from './core/voice';
import { CameraStage, type SourceMode } from './components/CameraStage';
import { SummaryModal } from './components/SummaryModal';
import {
  DemoPoseGenerator,
  renderDemoBoxerScene,
} from './runtime/demoPoseGenerator';
import {
  PoseTracker,
  drawPoseOverlay,
  requestCameraStream,
} from './runtime/poseTracker';
import { RoundRecorder } from './runtime/recorder';
import { WakeLockManager } from './runtime/wakeLock';
import { WebAudioBell } from './runtime/webAudioBell';
import { HybridVoiceAdapter } from './runtime/hybridVoice';

export interface AppProps {
  voiceAdapter?: VoiceAdapter;
  voiceAdapterFactory?: (settings: UserSettings) => VoiceAdapter;
  summaryAdapter?: SummaryAdapter;
  bell?: WebAudioBell;
  wakeLock?: WakeLockManager;
  recorder?: RoundRecorder;
  poseTracker?: PoseTracker;
  now?: () => number;
}

type ServerHealthState =
  | { online: true; llmProvider: string; ttsProvider: string }
  | { online: false };

const VOICE_BACKEND_LABELS: Readonly<Record<VoiceBackend, string>> = {
  auto: 'Automatic — HD server voice with phone fallback',
  browser: 'Phone Built-in Voice Only',
  custom: 'Custom Voice Server URL',
};

const VOICE_BACKEND_DESCRIPTIONS: Readonly<Record<VoiceBackend, string>> = {
  auto: 'Uses HD server coach voices when online, falling back seamlessly to your phone voice.',
  browser:
    'Skips server audio and uses only your phone or browser speech engine.',
  custom: 'Sends coaching cues directly to your custom TTS server URL below.',
};

const MINUTE_OPTIONS = Array.from({ length: 11 }, (_, i) => i);
const SECOND_STEP_OPTIONS = Array.from({ length: 12 }, (_, i) => i * 5);

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function sanitizeProviderLabel(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') {
    return fallback;
  }
  const trimmed = raw.trim();
  if (
    trimmed === '' ||
    trimmed === 'none' ||
    trimmed.length > 32 ||
    CONTROL_CHAR_RE.test(trimmed)
  ) {
    return fallback;
  }
  return trimmed;
}

function parseHealthStatus(payload: unknown): ServerHealthState | null {
  if (!isPlainRecord(payload) || payload.ok !== true) {
    return null;
  }
  const llm = isPlainRecord(payload.llm) ? payload.llm : null;
  const tts = isPlainRecord(payload.tts) ? payload.tts : null;
  const llmProvider =
    llm && llm.configured === true
      ? sanitizeProviderLabel(llm.provider, 'deterministic')
      : 'deterministic';
  const ttsProvider =
    tts && tts.configured === true
      ? sanitizeProviderLabel(tts.provider, 'browser')
      : 'browser';
  return {
    online: true,
    llmProvider,
    ttsProvider,
  };
}

interface HudState {
  phase: RoundPhase;
  clockText: string;
  countdownSeconds: number;
  leftPunches: number;
  rightPunches: number;
  totalPunches: number;
  guardAlert: boolean;
  footworkState: FootworkLiveState;
  activeCueText: string | null;
  isRecording: boolean;
  wakeLockActive: boolean;
}

function formatClock(totalSeconds: number): string {
  const safe = Number.isFinite(totalSeconds)
    ? Math.max(0, Math.ceil(totalSeconds))
    : 0;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

function formatShortDuration(totalSeconds: number): string {
  const safe = Number.isFinite(totalSeconds)
    ? Math.max(0, Math.round(totalSeconds))
    : 0;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

interface VoiceQualityStatus {
  tier: 'hd' | 'custom' | 'basic' | 'muted';
  title: string;
  detail: string;
  summaryLine: string;
}

function describeVoiceQuality(
  settings: UserSettings,
  serverHealth: ServerHealthState,
): VoiceQualityStatus {
  const summaryLine = serverHealth.online
    ? serverHealth.llmProvider === 'gemini'
      ? 'Round Breakdown: AI Cornerman (Gemini)'
      : serverHealth.llmProvider === 'openai'
        ? 'Round Breakdown: AI Cornerman (OpenAI)'
        : serverHealth.llmProvider !== 'deterministic'
          ? `Round Breakdown: AI Cornerman (${serverHealth.llmProvider})`
          : 'Round Breakdown: Built-in Instant Coach'
    : 'Round Breakdown: Built-in Instant Coach (Offline-ready)';

  if (!settings.voiceEnabled) {
    return {
      tier: 'muted',
      title: 'Voice Coaching Muted',
      detail:
        'Turn Voice On below whenever you want live coaching cues and spoken round breakdowns.',
      summaryLine,
    };
  }

  if (settings.voiceBackend === 'browser') {
    return {
      tier: 'basic',
      title: 'Basic Phone Voice (Browser Only)',
      detail:
        'Using your device built-in speech voice. Switch to Automatic in Advanced Audio for HD server voices.',
      summaryLine,
    };
  }

  const usingCustomEndpoint =
    settings.voiceBackend === 'custom' ||
    (settings.voiceBackend === 'auto' && settings.voicePersona === 'custom');

  if (usingCustomEndpoint) {
    const validCustom =
      sanitizeCustomVoiceEndpoint(settings.customVoiceEndpoint) !== '';
    return validCustom
      ? {
          tier: 'custom',
          title: 'Custom Voice Server Active',
          detail:
            'Streaming cues from your custom TTS endpoint with automatic phone fallback if unreachable.',
          summaryLine,
        }
      : {
          tier: 'basic',
          title: 'Custom Voice URL Needed',
          detail:
            'Add a valid TTS endpoint URL in Advanced Audio, or choose another Voice Coach above.',
          summaryLine,
        };
  }

  if (serverHealth.online) {
    if (serverHealth.ttsProvider === 'elevenlabs') {
      return {
        tier: 'hd',
        title: 'HD Coach Voice (ElevenLabs)',
        detail:
          'Lifelike expressive ringside voices active (with automatic phone fallback offline).',
        summaryLine,
      };
    }
    if (serverHealth.ttsProvider === 'openai') {
      return {
        tier: 'hd',
        title: 'HD Coach Voice (OpenAI)',
        detail:
          'Expressive neural coach voices active (with automatic phone fallback offline).',
        summaryLine,
      };
    }
    if (serverHealth.ttsProvider === 'local') {
      return {
        tier: 'hd',
        title: 'HD Local Voice (Mac mini)',
        detail:
          'Private $0 neural voice active on your Mac mini (with phone fallback offline).',
        summaryLine,
      };
    }
  }

  return {
    tier: 'basic',
    title: 'Basic Phone Voice',
    detail:
      'Add a free ElevenLabs key or local Kokoro TTS in .env for lifelike coach voices.',
    summaryLine,
  };
}

function defaultNow(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function defaultCreateVoiceAdapter(settings: UserSettings): VoiceAdapter {
  if (!settings.voiceEnabled) {
    return new NoopVoiceAdapter();
  }
  return new HybridVoiceAdapter({
    backend: settings.voiceBackend,
    endpoint: '/api/tts',
    customEndpoint: settings.customVoiceEndpoint,
  });
}

function isHudEqual(a: HudState, b: HudState): boolean {
  return (
    a.phase === b.phase &&
    a.clockText === b.clockText &&
    a.countdownSeconds === b.countdownSeconds &&
    a.leftPunches === b.leftPunches &&
    a.rightPunches === b.rightPunches &&
    a.totalPunches === b.totalPunches &&
    a.guardAlert === b.guardAlert &&
    a.footworkState === b.footworkState &&
    a.activeCueText === b.activeCueText &&
    a.isRecording === b.isRecording &&
    a.wakeLockActive === b.wakeLockActive
  );
}

export function App({
  voiceAdapter: injectedVoiceAdapter,
  voiceAdapterFactory,
  summaryAdapter: injectedSummaryAdapter,
  bell: injectedBell,
  wakeLock: injectedWakeLock,
  recorder: injectedRecorder,
  poseTracker: injectedPoseTracker,
  now: injectedNow,
}: AppProps) {
  const [settings, setSettings] = useState<UserSettings>(() => loadSettings());
  const [sourceMode, setSourceMode] = useState<SourceMode>(() =>
    settings.demoMode ? 'demo' : 'camera',
  );

  const [cameraError, setCameraError] = useState<string | null>(null);
  const [poseStatusMessage, setPoseStatusMessage] = useState<string | null>(null);
  const [replayFileName, setReplayFileName] = useState<string | null>(null);
  const [replayVideoUrl, setReplayVideoUrl] = useState<string | null>(null);
  const [serverHealth, setServerHealth] = useState<ServerHealthState>({
    online: false,
  });
  const [advancedAudioOpen, setAdvancedAudioOpen] = useState<boolean>(
    () =>
      settings.voiceBackend !== 'auto' || settings.voicePersona === 'custom',
  );

  const [summary, setSummary] = useState<CornermanSummary | null>(null);
  const [recordedVideoUrl, setRecordedVideoUrl] = useState<string | null>(null);
  const [isSpeakingSummary, setIsSpeakingSummary] = useState(false);

  const [hud, setHud] = useState<HudState>(() => ({
    phase: 'idle',
    clockText: formatClock(settings.roundDurationSeconds),
    countdownSeconds: 0,
    leftPunches: 0,
    rightPunches: 0,
    totalPunches: 0,
    guardAlert: false,
    footworkState: 'untracked',
    activeCueText: null,
    isRecording: false,
    wakeLockActive: false,
  }));

  const getNow = injectedNow ?? defaultNow;

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const timerRef = useRef<RoundTimer | null>(null);
  if (!timerRef.current) {
    timerRef.current = new RoundTimer(settings.roundDurationSeconds);
  }
  const analyzerRef = useRef<BoxingAnalyzer | null>(null);
  if (!analyzerRef.current) {
    analyzerRef.current = new BoxingAnalyzer({
      roundDurationSeconds: settings.roundDurationSeconds,
    });
  }
  const schedulerRef = useRef<CueScheduler | null>(null);
  if (!schedulerRef.current) {
    schedulerRef.current = new CueScheduler();
  }
  const demoGeneratorRef = useRef<DemoPoseGenerator | null>(null);
  if (!demoGeneratorRef.current) {
    demoGeneratorRef.current = new DemoPoseGenerator();
  }

  const summaryAdapterRef = useRef<SummaryAdapter | null>(null);
  if (!summaryAdapterRef.current) {
    summaryAdapterRef.current =
      injectedSummaryAdapter ??
      new HttpLlmSummaryAdapter({ endpoint: '/api/summary' });
  }
  const bellRef = useRef<WebAudioBell>(injectedBell ?? new WebAudioBell());
  const ownsBellRef = useRef<boolean>(!injectedBell);
  const recorderRef = useRef<RoundRecorder>(
    injectedRecorder ?? new RoundRecorder(),
  );
  const ownsRecorderRef = useRef<boolean>(!injectedRecorder);
  const poseTrackerRef = useRef<PoseTracker>(
    injectedPoseTracker ?? new PoseTracker(),
  );
  const ownsPoseTrackerRef = useRef<boolean>(!injectedPoseTracker);

  const wakeLockRef = useRef<WakeLockManager | null>(null);
  if (!wakeLockRef.current) {
    wakeLockRef.current =
      injectedWakeLock ??
      new WakeLockManager({
        onStateChange: (active) => {
          setHud((prev) =>
            prev.wakeLockActive === active
              ? prev
              : { ...prev, wakeLockActive: active },
          );
        },
      });
  }
  const ownsWakeLockRef = useRef<boolean>(!injectedWakeLock);

  const voiceRef = useRef<VoiceAdapter | null>(null);
  const ownsVoiceRef = useRef<boolean>(false);
  if (!voiceRef.current) {
    ownsVoiceRef.current = !injectedVoiceAdapter && !voiceAdapterFactory;
    voiceRef.current =
      injectedVoiceAdapter ??
      (voiceAdapterFactory
        ? voiceAdapterFactory(settings)
        : defaultCreateVoiceAdapter(settings));
  }

  const cameraStreamRef = useRef<MediaStream | null>(null);
  const replayUrlRef = useRef<string | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const cueExpiryMsRef = useRef<number>(0);
  const currentCueRef = useRef<string | null>(null);
  const guardAlertUntilMsRef = useRef<number>(0);
  const hudRef = useRef<HudState>(hud);
  const settingsRef = useRef<UserSettings>(settings);
  const sourceModeRef = useRef<SourceMode>(sourceMode);
  const isFinalizingRef = useRef<boolean>(false);
  const roundGenerationRef = useRef<number>(0);
  const summarySpeechEpochRef = useRef<number>(0);
  const voiceMountedRef = useRef<boolean>(false);

  hudRef.current = hud;
  settingsRef.current = settings;
  sourceModeRef.current = sourceMode;

  const commitHud = useCallback((next: HudState) => {
    if (!isHudEqual(hudRef.current, next)) {
      hudRef.current = next;
      setHud(next);
    }
  }, []);

  const updateSettings = useCallback(
    (updater: (prev: UserSettings) => UserSettings) => {
      setSettings((prev) => {
        const next = updater(prev);
        saveSettings(next);
        settingsRef.current = next;
        return next;
      });
    },
    [],
  );

  // Probe server readiness (/api/health) on mount with AbortController cleanup
  useEffect(() => {
    if (typeof globalThis.fetch !== 'function') {
      return;
    }
    let cancelled = false;
    const controller =
      typeof AbortController !== 'undefined' ? new AbortController() : null;

    void (async () => {
      try {
        const response = await globalThis.fetch('/api/health', {
          method: 'GET',
          signal: controller?.signal,
        });
        if (cancelled || !response.ok) {
          return;
        }
        const payload: unknown = await response.json();
        if (cancelled) {
          return;
        }
        const parsed = parseHealthStatus(payload);
        if (parsed) {
          setServerHealth(parsed);
        }
      } catch {
        if (!cancelled) {
          setServerHealth({ online: false });
        }
      }
    })();

    return () => {
      cancelled = true;
      controller?.abort();
    };
  }, []);

  // Rebuild VoiceAdapter only when voice settings or factory change after mount
  useEffect(() => {
    if (!voiceMountedRef.current) {
      voiceMountedRef.current = true;
      return;
    }
    const previous = voiceRef.current;
    const ownedPrevious = ownsVoiceRef.current;
    previous?.stop();
    if (ownedPrevious) {
      (previous as { dispose?: () => void } | null)?.dispose?.();
    }
    ownsVoiceRef.current = !injectedVoiceAdapter && !voiceAdapterFactory;
    voiceRef.current =
      injectedVoiceAdapter ??
      (voiceAdapterFactory
        ? voiceAdapterFactory(settings)
        : defaultCreateVoiceAdapter(settings));
  }, [
    settings.voiceEnabled,
    settings.voicePersona,
    settings.voiceBackend,
    settings.customVoiceEndpoint,
    injectedVoiceAdapter,
    voiceAdapterFactory,
  ]);

  const stopCameraTracks = useCallback(() => {
    if (cameraStreamRef.current) {
      for (const track of cameraStreamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore track stop failure
        }
      }
      cameraStreamRef.current = null;
    }
    if (videoRef.current && videoRef.current.srcObject !== null) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const stopLoop = useCallback(() => {
    if (rafIdRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
  }, []);

  // Manage camera stream and PoseTracker initialization based on sourceMode
  useEffect(() => {
    let cancelled = false;

    if (sourceMode !== 'camera') {
      stopCameraTracks();
      setCameraError(null);
      setPoseStatusMessage(null);
    }

    if (sourceMode === 'camera') {
      void (async () => {
        const { stream, errorMessage } = await requestCameraStream();
        if (cancelled) {
          if (stream) {
            for (const track of stream.getTracks()) {
              track.stop();
            }
          }
          return;
        }
        if (!stream) {
          setCameraError(errorMessage);
          return;
        }
        cameraStreamRef.current = stream;
        setCameraError(null);
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void Promise.resolve(videoRef.current.play?.()).catch(() => {});
        }
        const ok = await poseTrackerRef.current.init();
        if (!cancelled && !ok) {
          setPoseStatusMessage(poseTrackerRef.current.getErrorMessage());
        }
      })();
    } else if (sourceMode === 'replay' && replayVideoUrl) {
      void (async () => {
        const ok = await poseTrackerRef.current.init();
        if (!cancelled && !ok) {
          setPoseStatusMessage(poseTrackerRef.current.getErrorMessage());
        }
      })();
    }

    return () => {
      cancelled = true;
    };
  }, [sourceMode, replayVideoUrl, stopCameraTracks]);

  // Draw initial idle Demo Mode scene on canvas when switching to Demo Mode
  useEffect(() => {
    if (sourceMode !== 'demo' || hud.phase !== 'idle') {
      return;
    }
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext?.('2d');
    if (canvas && ctx && demoGeneratorRef.current) {
      const idleFrame = demoGeneratorRef.current.generateFrame(0, 0);
      renderDemoBoxerScene(ctx, idleFrame.landmarks, canvas.width, canvas.height);
      if (settings.showPoseOverlay) {
        drawPoseOverlay(
          ctx,
          idleFrame.landmarks,
          canvas.width,
          canvas.height,
          true,
          false,
        );
      }
    }
  }, [sourceMode, hud.phase, settings.showPoseOverlay]);

  // Full cleanup on unmount
  useEffect(() => {
    return () => {
      stopLoop();
      stopCameraTracks();
      if (replayUrlRef.current && typeof URL !== 'undefined') {
        URL.revokeObjectURL(replayUrlRef.current);
        replayUrlRef.current = null;
      }
      if (ownsRecorderRef.current) {
        recorderRef.current.dispose();
      }
      if (ownsPoseTrackerRef.current) {
        poseTrackerRef.current.dispose();
      }
      if (ownsWakeLockRef.current && wakeLockRef.current) {
        void wakeLockRef.current.dispose();
      }
      summarySpeechEpochRef.current += 1;
      voiceRef.current?.stop();
      if (ownsVoiceRef.current) {
        (voiceRef.current as { dispose?: () => void } | null)?.dispose?.();
      }
      if (ownsBellRef.current) {
        bellRef.current.dispose();
      }
    };
  }, [stopLoop, stopCameraTracks]);

  const speakSummaryText = useCallback(
    (text: string, activeSettings: UserSettings) => {
      if (!voiceRef.current) {
        return;
      }
      const speechEpoch = ++summarySpeechEpochRef.current;
      setIsSpeakingSummary(true);
      void Promise.resolve(
        voiceRef.current.speak(text, {
          persona: activeSettings.voicePersona,
          customEndpoint: activeSettings.customVoiceEndpoint,
        }),
      )
        .catch(() => {})
        .finally(() => {
          if (speechEpoch === summarySpeechEpochRef.current) {
            setIsSpeakingSummary(false);
          }
        });
    },
    [],
  );

  const speakCue = useCallback((cue: CoachingCue, activeSettings: UserSettings) => {
    const formatted = formatCueForPersona(cue, activeSettings.voicePersona);
    analyzerRef.current?.recordCueDelivered({ ...cue, text: formatted });
    currentCueRef.current = formatted;
    cueExpiryMsRef.current = cue.timestampMs + 3500;

    if (activeSettings.voiceEnabled && voiceRef.current) {
      void voiceRef.current
        .speak(formatted, {
          persona: activeSettings.voicePersona,
          customEndpoint: activeSettings.customVoiceEndpoint,
        })
        .catch(() => {});
    }
  }, []);

  const finalizeRound = useCallback(
    async (elapsedActiveMs: number) => {
      if (isFinalizingRef.current) {
        return;
      }
      isFinalizingRef.current = true;
      const runGeneration = roundGenerationRef.current;

      try {
        stopLoop();

        bellRef.current.ringRoundEnd();
        void wakeLockRef.current?.release();
        if (sourceModeRef.current === 'replay') {
          videoRef.current?.pause?.();
        }

        let videoUrl: string | null = null;
        try {
          videoUrl = await recorderRef.current.stop();
        } catch {
          videoUrl = null;
        }

        if (runGeneration !== roundGenerationRef.current) {
          const stillTracked = recorderRef.current.getObjectUrl?.() === videoUrl;
          recorderRef.current.revoke();
          if (
            videoUrl &&
            !stillTracked &&
            typeof URL !== 'undefined' &&
            typeof URL.revokeObjectURL === 'function'
          ) {
            URL.revokeObjectURL(videoUrl);
          }
          return;
        }
        setRecordedVideoUrl(videoUrl);

        const activeSettings = settingsRef.current;
        const telemetry =
          analyzerRef.current?.getTelemetry(elapsedActiveMs) ??
          new BoxingAnalyzer({
            roundDurationSeconds: activeSettings.roundDurationSeconds,
          }).getTelemetry(elapsedActiveMs);

        let generated: CornermanSummary;
        try {
          const adapter =
            summaryAdapterRef.current ?? new DeterministicSummaryAdapter();
          generated = await adapter.generateSummary({
            telemetry,
            persona: activeSettings.voicePersona,
          });
        } catch {
          generated = await new DeterministicSummaryAdapter().generateSummary({
            telemetry,
            persona: activeSettings.voicePersona,
          });
        }

        if (runGeneration !== roundGenerationRef.current) {
          return;
        }

        setSummary(generated);
        commitHud({
          ...hudRef.current,
          phase: 'ended',
          clockText: formatClock(
            Math.max(
              0,
              activeSettings.roundDurationSeconds - elapsedActiveMs / 1000,
            ),
          ),
          countdownSeconds: 0,
          leftPunches: telemetry.leftPunches,
          rightPunches: telemetry.rightPunches,
          totalPunches: telemetry.totalPunches,
          guardAlert: false,
          footworkState: 'untracked',
          activeCueText: null,
          isRecording: false,
          wakeLockActive: false,
        });

        if (activeSettings.voiceEnabled && voiceRef.current) {
          speakSummaryText(generated.spokenText, activeSettings);
        }
      } finally {
        isFinalizingRef.current = false;
      }
    },
    [commitHud, speakSummaryText, stopLoop],
  );

  const handleTimerEvents = useCallback(
    (events: RoundTimerEvent[], nowMs: number) => {
      const pacingCues: CoachingCue[] = [];
      let roundEndedMs: number | null = null;

      for (const event of events) {
        if (event.type === 'countdown_tick') {
          bellRef.current.playCountdownBeep(event.secondsLeft);
        } else if (event.type === 'round_start') {
          bellRef.current.ringRoundStart();
          if (
            settingsRef.current.recordRound &&
            sourceModeRef.current === 'camera' &&
            cameraStreamRef.current
          ) {
            recorderRef.current.start(cameraStreamRef.current);
          }
        } else if (event.type === 'warning_30s') {
          pacingCues.push({
            id: `pacing-30s-${event.timestampMs}`,
            category: 'pacing',
            priority: 'critical',
            issueKey: 'warning_30s',
            text: '30 seconds left! Pick up the pace!',
            timestampMs: nowMs,
            bypassGlobalCooldown: true,
          });
        } else if (event.type === 'warning_10s') {
          bellRef.current.playTenSecondClapper();
          pacingCues.push({
            id: `pacing-10s-${event.timestampMs}`,
            category: 'pacing',
            priority: 'critical',
            issueKey: 'warning_10s',
            text: '10 seconds! Empty the tank!',
            timestampMs: nowMs,
            bypassGlobalCooldown: true,
          });
        } else if (event.type === 'round_end') {
          roundEndedMs = event.elapsedActiveMs;
        }
      }

      return { pacingCues, roundEndedMs };
    },
    [],
  );

  const runLoopFrame = useCallback(() => {
    const timer = timerRef.current;
    const analyzer = analyzerRef.current;
    const scheduler = schedulerRef.current;
    if (!timer || !analyzer || !scheduler) {
      return;
    }

    const nowMs = getNow();
    const timerEvents = timer.tick(nowMs);
    const { pacingCues, roundEndedMs } = handleTimerEvents(timerEvents, nowMs);

    if (roundEndedMs !== null) {
      void finalizeRound(roundEndedMs);
      return;
    }

    const snapshot = timer.getSnapshot();
    const candidateCues: CoachingCue[] = [...pacingCues];
    const activeSettings = settingsRef.current;
    const mode = sourceModeRef.current;

    if (snapshot.phase === 'active') {
      let frame: PoseFrame | null = null;
      if (mode === 'demo' && demoGeneratorRef.current) {
        frame = demoGeneratorRef.current.generateFrame(
          nowMs,
          snapshot.elapsedActiveMs,
        );
      } else if (videoRef.current) {
        frame = poseTrackerRef.current.detectVideoFrame(videoRef.current, nowMs);
      }

      const canvas = canvasRef.current;
      const ctx = canvas?.getContext?.('2d');
      if (canvas && ctx) {
        if (mode === 'demo' && frame) {
          renderDemoBoxerScene(ctx, frame.landmarks, canvas.width, canvas.height);
          if (activeSettings.showPoseOverlay) {
            drawPoseOverlay(
              ctx,
              frame.landmarks,
              canvas.width,
              canvas.height,
              true,
              false,
            );
          }
        } else if (activeSettings.showPoseOverlay && frame) {
          drawPoseOverlay(
            ctx,
            frame.landmarks,
            canvas.width,
            canvas.height,
            mode === 'camera',
            true,
          );
        } else {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
        }
      }

      if (frame) {
        const frameResult = analyzer.analyzeFrame(frame);
        for (const c of frameResult.cues) {
          candidateCues.push(c);
          if (c.category === 'guard') {
            guardAlertUntilMsRef.current = nowMs + 1000;
          }
        }
      }

      const chosen = scheduler.selectCue(candidateCues, nowMs);
      if (chosen) {
        speakCue(chosen, activeSettings);
      }
    }

    if (currentCueRef.current && nowMs > cueExpiryMsRef.current) {
      currentCueRef.current = null;
    }

    const telemetry = analyzer.getTelemetry(snapshot.elapsedActiveMs);
    commitHud({
      phase: snapshot.phase,
      clockText: formatClock(snapshot.remainingSeconds),
      countdownSeconds: snapshot.countdownSecondsRemaining,
      leftPunches: telemetry.leftPunches,
      rightPunches: telemetry.rightPunches,
      totalPunches: telemetry.totalPunches,
      guardAlert: nowMs <= guardAlertUntilMsRef.current,
      footworkState: analyzer.getFootworkState(),
      activeCueText: currentCueRef.current,
      isRecording: recorderRef.current.isRecording(),
      wakeLockActive: wakeLockRef.current?.isActive() ?? false,
    });

    if (
      (snapshot.phase === 'countdown' || snapshot.phase === 'active') &&
      typeof requestAnimationFrame === 'function'
    ) {
      rafIdRef.current = requestAnimationFrame(runLoopFrame);
    }
  }, [commitHud, finalizeRound, getNow, handleTimerEvents, speakCue]);

  const startLoop = useCallback(() => {
    stopLoop();
    if (typeof requestAnimationFrame === 'function') {
      rafIdRef.current = requestAnimationFrame(runLoopFrame);
    }
  }, [runLoopFrame, stopLoop]);

  const resetRoundState = useCallback(
    (durationSeconds: RoundDurationSeconds) => {
      roundGenerationRef.current += 1;
      summarySpeechEpochRef.current += 1;
      stopLoop();
      isFinalizingRef.current = false;
      currentCueRef.current = null;
      cueExpiryMsRef.current = 0;
      guardAlertUntilMsRef.current = 0;
      voiceRef.current?.stop();
      setIsSpeakingSummary(false);
      setSummary(null);
      recorderRef.current.revoke();
      setRecordedVideoUrl(null);
      void wakeLockRef.current?.release();
      if (sourceModeRef.current === 'replay') {
        videoRef.current?.pause?.();
      }

      timerRef.current?.reset(durationSeconds);
      analyzerRef.current?.reset(durationSeconds);
      schedulerRef.current?.reset();

      commitHud({
        phase: 'idle',
        clockText: formatClock(durationSeconds),
        countdownSeconds: 0,
        leftPunches: 0,
        rightPunches: 0,
        totalPunches: 0,
        guardAlert: false,
        footworkState: 'untracked',
        activeCueText: null,
        isRecording: false,
        wakeLockActive: false,
      });
    },
    [commitHud, stopLoop],
  );

  const handleStartRound = () => {
    const timer = timerRef.current;
    const analyzer = analyzerRef.current;
    const scheduler = schedulerRef.current;
    if (!timer || !analyzer || !scheduler) {
      return;
    }

    roundGenerationRef.current += 1;
    summarySpeechEpochRef.current += 1;
    voiceRef.current?.stop();
    setIsSpeakingSummary(false);

    // Synchronous user-gesture unlocks for mobile/Bluetooth Web Audio & Web Speech
    bellRef.current.unlock();
    voiceRef.current?.unlock();

    isFinalizingRef.current = false;
    setSummary(null);
    recorderRef.current.revoke();
    setRecordedVideoUrl(null);
    currentCueRef.current = null;
    guardAlertUntilMsRef.current = 0;

    timer.reset(settings.roundDurationSeconds);
    analyzer.reset(settings.roundDurationSeconds);
    scheduler.reset();

    if (sourceMode === 'replay' && videoRef.current && replayVideoUrl) {
      videoRef.current.currentTime = 0;
      void Promise.resolve(videoRef.current.play?.()).catch(() => {});
    }

    const nowMs = getNow();
    const events = timer.start(nowMs);
    handleTimerEvents(events, nowMs);

    const snap = timer.getSnapshot();
    commitHud({
      phase: snap.phase,
      clockText: formatClock(snap.remainingSeconds),
      countdownSeconds: snap.countdownSecondsRemaining,
      leftPunches: 0,
      rightPunches: 0,
      totalPunches: 0,
      guardAlert: false,
      footworkState: 'untracked',
      activeCueText: null,
      isRecording: recorderRef.current.isRecording(),
      wakeLockActive: wakeLockRef.current?.isActive() ?? false,
    });

    void wakeLockRef.current?.acquire();
    startLoop();
  };

  const handlePauseOrResume = () => {
    const timer = timerRef.current;
    const analyzer = analyzerRef.current;
    if (!timer || !analyzer) {
      return;
    }

    const nowMs = getNow();
    const currentPhase = timer.getSnapshot().phase;

    if (currentPhase === 'active') {
      const events = timer.pause(nowMs);
      analyzer.notifyPause();
      stopLoop();
      if (sourceModeRef.current === 'replay') {
        videoRef.current?.pause?.();
      }
      const { roundEndedMs } = handleTimerEvents(events, nowMs);
      if (roundEndedMs !== null) {
        void finalizeRound(roundEndedMs);
        return;
      }
      const snap = timer.getSnapshot();
      commitHud({
        ...hudRef.current,
        phase: snap.phase,
        clockText: formatClock(snap.remainingSeconds),
      });
    } else if (currentPhase === 'paused') {
      timer.resume(nowMs);
      if (sourceModeRef.current === 'replay') {
        void Promise.resolve(videoRef.current?.play?.()).catch(() => {});
      }
      const snap = timer.getSnapshot();
      commitHud({
        ...hudRef.current,
        phase: snap.phase,
        clockText: formatClock(snap.remainingSeconds),
      });
      startLoop();
    }
  };

  const handleEndRound = () => {
    const timer = timerRef.current;
    if (!timer) {
      return;
    }

    const prevPhase = timer.getSnapshot().phase;
    const nowMs = getNow();
    const events = timer.endEarly(nowMs);

    if (prevPhase === 'countdown') {
      resetRoundState(settings.roundDurationSeconds);
      return;
    }

    const endEvent = events.find((event) => event.type === 'round_end');
    if (endEvent && endEvent.type === 'round_end') {
      void finalizeRound(endEvent.elapsedActiveMs);
    }
  };

  const handleDurationChange = (duration: RoundDurationSeconds) => {
    const normalized = normalizeRoundDurationSeconds(
      duration,
      settings.roundDurationSeconds,
    );
    updateSettings((prev) => ({
      ...prev,
      roundDurationSeconds: normalized,
    }));
    if (hud.phase === 'idle') {
      resetRoundState(normalized);
    }
  };

  const handleCustomDurationPartsChange = (mins: number, secs: number) => {
    const safeMins = Number.isFinite(mins) ? Math.max(0, Math.min(10, mins)) : 0;
    const safeSecs = Number.isFinite(secs) ? Math.max(0, Math.min(59, secs)) : 0;
    const rawTotal = safeMins * 60 + safeSecs;
    const clamped = Math.min(
      MAX_ROUND_DURATION_SECONDS,
      Math.max(MIN_ROUND_DURATION_SECONDS, Math.round(rawTotal)),
    );
    handleDurationChange(clamped);
  };

  const handlePersonaChange = (persona: VoicePersonaId) => {
    if (persona === 'custom') {
      setAdvancedAudioOpen(true);
    }
    updateSettings((prev) => ({
      ...prev,
      voicePersona: persona,
    }));
  };

  const handleSourceModeChange = (mode: SourceMode) => {
    if (hud.phase !== 'idle' || summary !== null) {
      resetRoundState(settings.roundDurationSeconds);
    }
    setSourceMode(mode);
    updateSettings((prev) => ({
      ...prev,
      demoMode: mode === 'demo',
    }));
  };

  const handleSelectReplayFile = (file: File) => {
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      return;
    }
    if (replayUrlRef.current) {
      URL.revokeObjectURL(replayUrlRef.current);
      replayUrlRef.current = null;
    }
    const nextUrl = URL.createObjectURL(file);
    replayUrlRef.current = nextUrl;
    setReplayFileName(file.name);
    setReplayVideoUrl(nextUrl);
  };

  const handleToggleSummarySpeech = () => {
    if (!summary || !voiceRef.current) {
      return;
    }
    if (isSpeakingSummary) {
      summarySpeechEpochRef.current += 1;
      voiceRef.current.stop();
      setIsSpeakingSummary(false);
      return;
    }
    if (!settings.voiceEnabled) {
      return;
    }
    voiceRef.current.unlock();
    speakSummaryText(summary.spokenText, settings);
  };

  const handleTestVoice = () => {
    if (!settings.voiceEnabled || !voiceRef.current) {
      return;
    }
    voiceRef.current.unlock();
    const previewCue = formatCueForPersona(
      {
        id: 'voice-preview',
        category: 'positive',
        priority: 'medium',
        text: 'Cornerman ready. Keep your guard tight and snap your jab.',
        timestampMs: 0,
        issueKey: 'good_rhythm',
      },
      settings.voicePersona,
    );
    void Promise.resolve(
      voiceRef.current.speak(previewCue, {
        persona: settings.voicePersona,
        customEndpoint: settings.customVoiceEndpoint,
      }),
    ).catch(() => {});
  };

  const showCustomEndpointInput =
    settings.voiceBackend === 'custom' ||
    (settings.voiceBackend === 'auto' && settings.voicePersona === 'custom');
  const hasInvalidCustomEndpoint =
    showCustomEndpointInput &&
    settings.customVoiceEndpoint.trim() !== '' &&
    sanitizeCustomVoiceEndpoint(settings.customVoiceEndpoint) === '';

  const activePersonaDef = Object.prototype.hasOwnProperty.call(
    VOICE_PERSONAS,
    settings.voicePersona,
  )
    ? VOICE_PERSONAS[settings.voicePersona]
    : VOICE_PERSONAS.default_male;

  const voiceQuality = describeVoiceQuality(settings, serverHealth);

  const currentDurationMinutes = Math.floor(settings.roundDurationSeconds / 60);
  const currentDurationSeconds = settings.roundDurationSeconds % 60;
  const secondOptions = SECOND_STEP_OPTIONS.includes(currentDurationSeconds)
    ? SECOND_STEP_OPTIONS
    : [...SECOND_STEP_OPTIONS, currentDurationSeconds].sort((a, b) => a - b);

  const isRoundRunning =
    hud.phase === 'countdown' ||
    hud.phase === 'active' ||
    hud.phase === 'paused';

  return (
    <main className="app-shell">
      <header className="top-bar">
        <div>
          <h1 className="app-title">Boxing Mate</h1>
          <p className="app-subtitle">On-device real-time cornerman</p>
        </div>
        <span className="persona-badge">{activePersonaDef.name}</span>
      </header>

      <CameraStage
        sourceMode={sourceMode}
        onSourceModeChange={handleSourceModeChange}
        videoRef={videoRef}
        canvasRef={canvasRef}
        phase={hud.phase}
        clockText={hud.clockText}
        countdownSeconds={hud.countdownSeconds}
        leftPunches={hud.leftPunches}
        rightPunches={hud.rightPunches}
        totalPunches={hud.totalPunches}
        guardAlert={hud.guardAlert}
        footworkState={hud.footworkState}
        activeCueText={hud.activeCueText}
        isRecording={hud.isRecording}
        wakeLockActive={hud.wakeLockActive}
        cameraError={cameraError}
        poseStatusMessage={poseStatusMessage}
        replayFileName={replayFileName}
        replayVideoUrl={replayVideoUrl}
        onSelectReplayFile={handleSelectReplayFile}
        onSwitchToDemo={() => handleSourceModeChange('demo')}
      />

      <section className="controls-panel" aria-label="Round controls">
        {!isRoundRunning ? (
          <button
            type="button"
            className="btn btn-primary btn-ergonomic btn-full"
            onClick={handleStartRound}
          >
            Start Round
          </button>
        ) : (
          <div className="active-controls-row">
            {hud.phase !== 'countdown' && (
              <button
                type="button"
                className="btn btn-secondary btn-ergonomic"
                onClick={handlePauseOrResume}
              >
                {hud.phase === 'paused' ? 'Resume' : 'Pause'}
              </button>
            )}
            <button
              type="button"
              className="btn btn-danger btn-ergonomic"
              onClick={handleEndRound}
            >
              {hud.phase === 'countdown' ? 'Cancel' : 'End Round'}
            </button>
          </div>
        )}

        <div className="settings-section">
          <div className="duration-block">
            <div className="setting-row">
              <span className="setting-label">
                Round Length{' '}
                <strong
                  className="duration-badge tabular"
                  aria-label="Selected round length"
                >
                  {formatShortDuration(settings.roundDurationSeconds)}
                </strong>
              </span>
              <div
                className="segmented-group"
                role="group"
                aria-label="Round duration"
              >
                {ROUND_DURATION_PRESETS_SECONDS.map((seconds) => {
                  const selected = settings.roundDurationSeconds === seconds;
                  return (
                    <button
                      key={seconds}
                      type="button"
                      aria-pressed={selected}
                      disabled={isRoundRunning}
                      className={`segment-btn ${selected ? 'segment-btn-active' : ''}`}
                      onClick={() => handleDurationChange(seconds)}
                    >
                      {formatShortDuration(seconds)}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="duration-pickers" aria-label="Custom round duration">
              <label className="duration-picker-field">
                <span className="duration-picker-label">Min (0–10)</span>
                <select
                  aria-label="Round minutes"
                  className="select-input duration-select tabular"
                  disabled={isRoundRunning}
                  value={currentDurationMinutes}
                  onChange={(event) =>
                    handleCustomDurationPartsChange(
                      Number(event.target.value),
                      currentDurationSeconds,
                    )
                  }
                >
                  {MINUTE_OPTIONS.map((mins) => (
                    <option key={mins} value={mins}>
                      {mins}
                    </option>
                  ))}
                </select>
              </label>
              <span className="duration-colon" aria-hidden="true">
                :
              </span>
              <label className="duration-picker-field">
                <span className="duration-picker-label">Sec (00–55)</span>
                <select
                  aria-label="Round seconds"
                  className="select-input duration-select tabular"
                  disabled={isRoundRunning}
                  value={currentDurationSeconds}
                  onChange={(event) =>
                    handleCustomDurationPartsChange(
                      currentDurationMinutes,
                      Number(event.target.value),
                    )
                  }
                >
                  {secondOptions.map((secs) => (
                    <option key={secs} value={secs}>
                      {secs.toString().padStart(2, '0')}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>

          <div className="voice-coach-block">
            <div className="setting-row">
              <label htmlFor="persona-select" className="setting-label">
                Voice Coach
              </label>
              <div className="voice-coach-controls">
                <select
                  id="persona-select"
                  className="select-input"
                  value={settings.voicePersona}
                  onChange={(event) =>
                    handlePersonaChange(event.target.value as VoicePersonaId)
                  }
                >
                  {VOICE_PERSONA_LIST.map((persona) => (
                    <option key={persona.id} value={persona.id}>
                      {persona.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn btn-secondary btn-compact"
                  disabled={!settings.voiceEnabled}
                  onClick={handleTestVoice}
                >
                  Test Voice
                </button>
              </div>
            </div>
            <p className="persona-description">{activePersonaDef.description}</p>
          </div>

          <div
            className={`voice-status-card voice-status-card-${voiceQuality.tier}`}
            role="status"
            aria-label="Voice quality status"
          >
            <div className="voice-status-title">{voiceQuality.title}</div>
            <p className="voice-status-detail">{voiceQuality.detail}</p>
            <p className="voice-status-summary">{voiceQuality.summaryLine}</p>
          </div>

          <details
            className="advanced-audio-details"
            open={advancedAudioOpen}
          >
            <summary
              className="advanced-audio-summary"
              onClick={(event) => {
                event.preventDefault();
                setAdvancedAudioOpen((prev) => !prev);
              }}
            >
              Advanced Audio
            </summary>
            <div className="advanced-audio-body">
              <div className="setting-row setting-row-stack">
                <label htmlFor="voice-backend-select" className="setting-label">
                  Voice Engine Override
                </label>
                <select
                  id="voice-backend-select"
                  className="select-input"
                  value={settings.voiceBackend}
                  onChange={(event) =>
                    updateSettings((prev) => ({
                      ...prev,
                      voiceBackend: event.target.value as VoiceBackend,
                    }))
                  }
                >
                  {VOICE_BACKENDS.map((backend) => (
                    <option key={backend} value={backend}>
                      {VOICE_BACKEND_LABELS[backend]}
                    </option>
                  ))}
                </select>
                <span className="setting-help">
                  {VOICE_BACKEND_DESCRIPTIONS[settings.voiceBackend]}
                </span>
              </div>

              {showCustomEndpointInput && (
                <div className="setting-row setting-row-stack">
                  <label
                    htmlFor="custom-endpoint-input"
                    className="setting-label"
                  >
                    Custom TTS Endpoint
                  </label>
                  <input
                    id="custom-endpoint-input"
                    type="url"
                    className="text-input"
                    placeholder="https://tts.example.com/speak"
                    value={settings.customVoiceEndpoint}
                    onChange={(event) =>
                      updateSettings((prev) => ({
                        ...prev,
                        customVoiceEndpoint: event.target.value,
                      }))
                    }
                  />
                  <span className="setting-help">
                    Optional HTTPS or /api/tts endpoint for your own cloned or
                    self-hosted voice server.
                  </span>
                  {hasInvalidCustomEndpoint && (
                    <span className="input-hint-error" role="status">
                      Use https://, http://, or a relative /api/tts path.
                    </span>
                  )}
                </div>
              )}
            </div>
          </details>

          <div className="toggles-grid">
            <button
              type="button"
              aria-pressed={settings.voiceEnabled}
              className={`toggle-chip ${settings.voiceEnabled ? 'toggle-chip-on' : ''}`}
              onClick={() =>
                updateSettings((prev) => ({
                  ...prev,
                  voiceEnabled: !prev.voiceEnabled,
                }))
              }
            >
              Voice: {settings.voiceEnabled ? 'On' : 'Off'}
            </button>
            <button
              type="button"
              aria-pressed={settings.showPoseOverlay}
              className={`toggle-chip ${settings.showPoseOverlay ? 'toggle-chip-on' : ''}`}
              onClick={() =>
                updateSettings((prev) => ({
                  ...prev,
                  showPoseOverlay: !prev.showPoseOverlay,
                }))
              }
            >
              Overlay: {settings.showPoseOverlay ? 'On' : 'Off'}
            </button>
            <button
              type="button"
              aria-pressed={settings.recordRound}
              className={`toggle-chip ${settings.recordRound ? 'toggle-chip-on' : ''}`}
              onClick={() =>
                updateSettings((prev) => ({
                  ...prev,
                  recordRound: !prev.recordRound,
                }))
              }
            >
              Record: {settings.recordRound ? 'On' : 'Off'}
            </button>
          </div>
        </div>
      </section>

      {summary && (
        <SummaryModal
          summary={summary}
          isSpeaking={isSpeakingSummary}
          voiceEnabled={settings.voiceEnabled}
          recordedVideoUrl={recordedVideoUrl}
          onToggleSpeech={handleToggleSummarySpeech}
          onNextRound={() => resetRoundState(settings.roundDurationSeconds)}
          onDone={() => resetRoundState(settings.roundDurationSeconds)}
        />
      )}
    </main>
  );
}

export default App;
