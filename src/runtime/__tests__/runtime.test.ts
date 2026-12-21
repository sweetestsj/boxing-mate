import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BoxingAnalyzer } from '../../core/analyzer';
import { POSE_LANDMARK } from '../../core/types';
import { DemoPoseGenerator, renderDemoBoxerScene } from '../demoPoseGenerator';
import {
  PoseTracker,
  drawPoseOverlay,
  requestCameraStream,
  type PoseLandmarkerLike,
} from '../poseTracker';
import { RoundRecorder, type MediaRecorderLike } from '../recorder';
import { WakeLockManager, type WakeLockSentinelLike } from '../wakeLock';
import { WebAudioBell, type AudioContextLike } from '../webAudioBell';
import type { FetchLike, VoiceAdapter } from '../../core/types';
import {
  HybridVoiceAdapter,
  type HybridAudioBufferSourceNodeLike,
  type HybridAudioContextLike,
} from '../hybridVoice';
import {
  WebSpeechVoiceAdapter,
  selectVoiceForPersona,
  type SpeechSynthesisLike,
  type SpeechUtteranceLike,
} from '../webSpeechVoice';
import {
  VoiceSampleRecorder,
  blobToBase64,
} from '../voiceRecorder';
import {
  isAdminPathname,
  normalizeVoiceProfile,
} from '../voiceApi';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('WebAudioBell', () => {
  it('degrades safely when AudioContext is unavailable', () => {
    const bell = new WebAudioBell({ createAudioContext: () => null });
    expect(() => bell.unlock()).not.toThrow();
    expect(() => bell.playCountdownBeep(3)).not.toThrow();
    expect(() => bell.ringRoundStart()).not.toThrow();
    expect(() => bell.playTenSecondClapper()).not.toThrow();
    expect(() => bell.ringRoundEnd()).not.toThrow();
    expect(() => bell.dispose()).not.toThrow();
  });

  it('unlocks synchronously and synthesizes countdown, start, clapper, and end tones', () => {
    const oscCalls: Array<{ freq: number; start: number; stop: number }> = [];
    let resumed = false;
    let closed = false;
    let bufferPlayed = false;

    const fakeCtx: AudioContextLike = {
      currentTime: 10,
      sampleRate: 44100,
      state: 'suspended',
      destination: {},
      resume() {
        resumed = true;
      },
      close() {
        closed = true;
      },
      createOscillator() {
        const record = { freq: 0, start: 0, stop: 0 };
        oscCalls.push(record);
        return {
          type: 'sine',
          frequency: {
            value: 0,
            setValueAtTime(val: number) {
              record.freq = val;
            },
          },
          connect() {},
          start(when = 0) {
            record.start = when;
          },
          stop(when = 0) {
            record.stop = when;
          },
        };
      },
      createGain() {
        return {
          gain: {
            value: 0,
            setValueAtTime() {},
            exponentialRampToValueAtTime() {},
          },
          connect() {},
        };
      },
      createBuffer() {
        return {};
      },
      createBufferSource() {
        return {
          buffer: null,
          connect() {},
          start() {
            bufferPlayed = true;
          },
        };
      },
    };

    const bell = new WebAudioBell({ createAudioContext: () => fakeCtx });
    bell.unlock();
    expect(resumed).toBe(true);
    expect(bufferPlayed).toBe(true);

    bell.playCountdownBeep(3);
    bell.playCountdownBeep(1);
    expect(oscCalls.slice(0, 2).map((c) => c.freq)).toEqual([660, 880]);

    const countBeforeStart = oscCalls.length;
    bell.ringRoundStart();
    expect(oscCalls.length - countBeforeStart).toBe(4);

    const countBeforeClap = oscCalls.length;
    bell.playTenSecondClapper();
    expect(oscCalls.length - countBeforeClap).toBe(6);

    const countBeforeEnd = oscCalls.length;
    bell.ringRoundEnd();
    expect(oscCalls.length - countBeforeEnd).toBe(12);

    bell.dispose();
    expect(closed).toBe(true);
    expect(bell.isSupported()).toBe(false);
    bell.ringRoundStart();
    expect(oscCalls.length - countBeforeEnd).toBe(12);
  });
});

describe('WebSpeechVoiceAdapter', () => {
  it('safely no-ops when speechSynthesis is absent', async () => {
    const adapter = new WebSpeechVoiceAdapter({ synthesis: null });
    expect(adapter.isSupported()).toBe(false);
    expect(() => adapter.unlock()).not.toThrow();
    await expect(adapter.speak('Hands up!')).resolves.toBeUndefined();
    expect(() => adapter.stop()).not.toThrow();
  });

  it('unlocks on gesture, maps persona pitch/rate/voice, and resolves on stop()', async () => {
    const spoken: SpeechUtteranceLike[] = [];
    let cancelled = 0;

    const fakeSynthesis: SpeechSynthesisLike = {
      speak(utt) {
        spoken.push(utt);
      },
      cancel() {
        cancelled += 1;
      },
      resume() {},
      getVoices() {
        return [
          { name: 'Samantha', lang: 'en-US', default: true },
          { name: 'Daniel', lang: 'en-GB' },
        ];
      },
    };

    const makeUtterance = (text: string): SpeechUtteranceLike => ({
      text,
      lang: '',
      pitch: 1,
      rate: 1,
      volume: 1,
      voice: null,
      onend: null,
      onerror: null,
    });

    const adapter = new WebSpeechVoiceAdapter({
      synthesis: fakeSynthesis,
      createUtterance: makeUtterance,
    });

    expect(adapter.isSupported()).toBe(true);
    adapter.unlock();
    expect(spoken).toHaveLength(1);
    expect(spoken[0].volume).toBe(0);

    const speakPromise = adapter.speak('Keep that chin tucked!', {
      persona: 'old_school_cornerman',
    });
    expect(spoken).toHaveLength(2);
    expect(spoken[1].voice?.name).toBe('Daniel');
    expect(spoken[1].pitch).toBeLessThan(1);
    spoken[1].onend?.();
    await speakPromise;

    // stop() cancels synthesis and settles pending speak promise immediately
    const pending = adapter.speak('Move your head!', {
      persona: 'default_female',
    });
    expect(spoken[2].voice?.name).toBe('Samantha');
    adapter.stop();
    await pending;
    expect(cancelled).toBeGreaterThanOrEqual(2);
  });

  it('ranks Natural/Neural/Google/Enhanced/Premium/Siri voices ahead of robotic defaults and tunes pitch/rate for all 7 personas', async () => {
    const voices = [
      { name: 'eSpeak Robotic Male (Compact)', lang: 'en-US', default: true },
      { name: 'David', lang: 'en-US' },
      { name: 'Google US English Female', lang: 'en-US' },
      { name: 'Microsoft Andrew Online (Natural) - English', lang: 'en-US' },
      { name: 'Ava (Enhanced)', lang: 'en-US' },
      { name: 'Microsoft Jenny (Neural)', lang: 'en-US' },
    ];

    expect(selectVoiceForPersona(voices, 'default_male')?.name).toBe(
      'Microsoft Andrew Online (Natural) - English',
    );
    expect(selectVoiceForPersona(voices, 'drill_sergeant')?.name).toBe(
      'Microsoft Andrew Online (Natural) - English',
    );
    expect(selectVoiceForPersona(voices, 'default_female')?.name).toBe(
      'Microsoft Jenny (Neural)',
    );
    expect(
      selectVoiceForPersona(
        [
          { name: 'Samantha (Compact)', lang: 'en-US', default: true },
          { name: 'Siri Female (Premium)', lang: 'en-US' },
        ],
        'default_female',
      )?.name,
    ).toBe('Siri Female (Premium)');
    expect(
      selectVoiceForPersona(
        [
          { name: 'Default Robotic', lang: 'en-US', default: true },
          { name: 'Google UK English Male', lang: 'en-GB' },
        ],
        'zen_counterpuncher',
      )?.name,
    ).toBe('Google UK English Male');

    const spoken: SpeechUtteranceLike[] = [];
    const adapter = new WebSpeechVoiceAdapter({
      synthesis: {
        speak(utt) {
          spoken.push(utt);
        },
        cancel() {},
        getVoices: () => voices,
      },
      createUtterance: (text) => ({
        text,
        lang: '',
        pitch: 1,
        rate: 1,
        volume: 1,
        voice: null,
        onend: null,
        onerror: null,
      }),
    });

    const pDrill = adapter.speak('Hands up now!', { persona: 'drill_sergeant' });
    expect(spoken[0].rate).toBeGreaterThan(1.08);
    expect(spoken[0].pitch).toBeLessThan(0.85);
    expect(spoken[0].voice?.name).toBe(
      'Microsoft Andrew Online (Natural) - English',
    );
    spoken[0].onend?.();
    await pDrill;

    const pZen = adapter.speak('Breathe and flow.', {
      persona: 'zen_counterpuncher',
    });
    expect(spoken[1].rate).toBeLessThan(1.0);
    spoken[1].onend?.();
    await pZen;
  });
});

describe('WakeLockManager', () => {
  it('acquires, re-acquires on visibilitychange, and cleans up listeners on release/dispose', async () => {
    let visibilityListeners = new Set<() => void>();
    let docVisibility = 'visible';
    let requestCount = 0;
    let releaseCount = 0;
    const stateEvents: boolean[] = [];
    let lastReleaseListener: (() => void) | undefined;

    const fakeSentinel = (): WakeLockSentinelLike => ({
      released: false,
      release() {
        releaseCount += 1;
      },
      addEventListener(_type, listener) {
        lastReleaseListener = listener;
      },
      removeEventListener(_type, listener) {
        if (lastReleaseListener === listener) {
          lastReleaseListener = undefined;
        }
      },
    });

    const manager = new WakeLockManager({
      wakeLockApi: {
        async request() {
          requestCount += 1;
          return fakeSentinel();
        },
      },
      documentRef: {
        get visibilityState() {
          return docVisibility;
        },
        addEventListener(_type, listener) {
          visibilityListeners.add(listener);
        },
        removeEventListener(_type, listener) {
          visibilityListeners.delete(listener);
        },
      },
      onStateChange: (active) => stateEvents.push(active),
    });

    expect(manager.isSupported()).toBe(true);
    expect(await manager.acquire()).toBe(true);
    expect(manager.isActive()).toBe(true);
    expect(requestCount).toBe(1);
    expect(visibilityListeners.size).toBe(1);

    // Simulate OS releasing lock when tab was hidden, then returning visible
    lastReleaseListener?.();
    expect(manager.isActive()).toBe(false);

    docVisibility = 'visible';
    for (const listener of visibilityListeners) {
      listener();
    }
    await Promise.resolve();
    expect(requestCount).toBe(2);
    expect(manager.isActive()).toBe(true);

    await manager.dispose();
    expect(releaseCount).toBe(1);
    expect(visibilityListeners.size).toBe(0);
    expect(manager.isActive()).toBe(false);
    expect(stateEvents).toContain(true);
    expect(stateEvents[stateEvents.length - 1]).toBe(false);
  });

  it('handles unsupported WakeLock API safely', async () => {
    const manager = new WakeLockManager({ wakeLockApi: null, documentRef: null });
    expect(manager.isSupported()).toBe(false);
    expect(await manager.acquire()).toBe(false);
    await expect(manager.release()).resolves.toBeUndefined();
  });

  it('releases stale sentinels immediately on acquire()->release()->acquire() and concurrent acquire() races', async () => {
    const resolvers: Array<(s: WakeLockSentinelLike) => void> = [];
    const releasedIds: number[] = [];
    let nextId = 0;

    const makeSentinel = (): WakeLockSentinelLike => {
      const id = ++nextId;
      return {
        released: false,
        release() {
          releasedIds.push(id);
        },
        addEventListener() {},
        removeEventListener() {},
      };
    };

    const manager = new WakeLockManager({
      wakeLockApi: {
        request() {
          return new Promise<WakeLockSentinelLike>((resolve) => {
            resolvers.push(resolve);
          });
        },
      },
      documentRef: null,
    });

    // Exact QA repro: acquire #1 pending -> release -> acquire #2 pending -> #2 resolves first -> #1 resolves late
    const p1 = manager.acquire();
    await manager.release();
    const p2 = manager.acquire();

    expect(resolvers).toHaveLength(2);
    resolvers[1](makeSentinel()); // id 1 (for request #2)
    expect(await p2).toBe(true);
    expect(manager.isActive()).toBe(true);

    resolvers[0](makeSentinel()); // id 2 (stale request #1 resolving late)
    expect(await p1).toBe(false);
    expect(releasedIds).toEqual([2]); // Stale sentinel #1 immediately released
    expect(manager.isActive()).toBe(true);

    await manager.dispose();
    expect(releasedIds).toEqual([2, 1]); // Both sentinels released cleanly
  });
});

describe('RoundRecorder', () => {
  it('records chunks with supported MIME type, produces Blob URL, and guarantees URL revocation', async () => {
    const revokedUrls: string[] = [];
    let createdCount = 0;
    let recordedMime: string | undefined;
    let mockInstance: MediaRecorderLike | null = null;

    const recorder = new RoundRecorder({
      isTypeSupported: (mime) => mime === 'video/webm;codecs=vp8,opus',
      createRecorder: (_stream, mime) => {
        recordedMime = mime;
        const inst: MediaRecorderLike = {
          state: 'inactive',
          mimeType: mime,
          ondataavailable: null,
          onstop: null,
          onerror: null,
          start() {
            (this as { state: string }).state = 'recording';
          },
          stop() {
            (this as { state: string }).state = 'inactive';
            this.ondataavailable?.({ data: new Blob(['chunk'], { type: mime }) });
            this.onstop?.();
          },
        };
        mockInstance = inst;
        return inst;
      },
      urlApi: {
        createObjectURL() {
          createdCount += 1;
          return `blob:round-${createdCount}`;
        },
        revokeObjectURL(url) {
          revokedUrls.push(url);
        },
      },
    });

    expect(recorder.isSupported()).toBe(true);
    expect(recorder.start({} as MediaStream)).toBe(true);
    expect(recordedMime).toBe('video/webm;codecs=vp8,opus');
    expect(recorder.isRecording()).toBe(true);
    expect(mockInstance).not.toBeNull();

    const url = await recorder.stop();
    expect(url).toBe('blob:round-1');
    expect(recorder.getObjectUrl()).toBe('blob:round-1');

    recorder.dispose();
    expect(revokedUrls).toEqual(['blob:round-1']);
    expect(recorder.getObjectUrl()).toBeNull();
  });

  it('handles missing stream or unsupported MediaRecorder gracefully', async () => {
    const recorder = new RoundRecorder({
      createRecorder: () => {
        throw new Error('Unsupported');
      },
    });
    expect(recorder.start(null)).toBe(false);
    expect(recorder.start({} as MediaStream)).toBe(false);
    expect(await recorder.stop()).toBeNull();
  });

  it('resolves stop() with null on timeout and settles pending stop() cleanly on dispose() or revoke() without leaking ObjectURLs', async () => {
    vi.useFakeTimers();

    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];

    const hangingRecorder = (): MediaRecorderLike => ({
      state: 'inactive',
      ondataavailable: null,
      onstop: null,
      onerror: null,
      start() {
        (this as { state: string }).state = 'recording';
      },
      stop() {
        // Deliberately never fires onstop or onerror
        (this as { state: string }).state = 'inactive';
      },
    });

    const urlApi = {
      createObjectURL() {
        const u = `blob:rec-${createdUrls.length + 1}`;
        createdUrls.push(u);
        return u;
      },
      revokeObjectURL(url: string) {
        revokedUrls.push(url);
      },
    };

    // 1. Timeout prevents hanging forever
    const timeoutRec = new RoundRecorder({
      createRecorder: hangingRecorder,
      urlApi,
      stopTimeoutMs: 1000,
    });
    expect(timeoutRec.start({} as MediaStream)).toBe(true);
    const timeoutStopPromise = timeoutRec.stop();
    await vi.advanceTimersByTimeAsync(1000);
    await expect(timeoutStopPromise).resolves.toBeNull();
    expect(createdUrls).toEqual([]);

    // 2. dispose() during pending stop() resolves immediately and blocks late onstop ObjectURL creation
    let capturedInst: MediaRecorderLike | null = null;
    const disposeRec = new RoundRecorder({
      createRecorder: () => {
        capturedInst = {
          state: 'inactive',
          ondataavailable: null,
          onstop: null,
          onerror: null,
          start() {
            (this as { state: string }).state = 'recording';
          },
          stop() {
            (this as { state: string }).state = 'inactive';
            this.ondataavailable?.({ data: new Blob(['chunk']) });
          },
        };
        return capturedInst;
      },
      urlApi,
    });
    disposeRec.start({} as MediaStream);
    const disposeStopPromise = disposeRec.stop();
    disposeRec.dispose();
    await expect(disposeStopPromise).resolves.toBeNull();
    // Simulate late onstop attempt if a broken implementation kept callback
    (capturedInst as MediaRecorderLike | null)?.onstop?.();
    expect(createdUrls).toEqual([]);
    expect(revokedUrls).toEqual([]);

    // 3. revoke() during pending stop() cancels ObjectURL creation and resolves null
    let revokeInst: MediaRecorderLike | null = null;
    const revokeRec = new RoundRecorder({
      createRecorder: () => {
        revokeInst = {
          state: 'inactive',
          ondataavailable: null,
          onstop: null,
          onerror: null,
          start() {
            (this as { state: string }).state = 'recording';
          },
          stop() {
            (this as { state: string }).state = 'inactive';
            this.ondataavailable?.({ data: new Blob(['chunk']) });
          },
        };
        return revokeInst;
      },
      urlApi,
    });
    revokeRec.start({} as MediaStream);
    const revokeStopPromise = revokeRec.stop();
    revokeRec.revoke();
    await expect(revokeStopPromise).resolves.toBeNull();
    (revokeInst as MediaRecorderLike | null)?.onstop?.();
    expect(createdUrls).toEqual([]);
  });
});

describe('DemoPoseGenerator & BoxingAnalyzer integration', () => {
  it('generates deterministic 33-landmark choreography producing punches, guard drop, footwork cues, and lull', () => {
    const generator = new DemoPoseGenerator();
    const analyzer = new BoxingAnalyzer({ roundDurationSeconds: 60 });

    const seenCueCategories = new Set<string>();
    const seenFootworkStates = new Set<string>();
    for (let t = 0; t <= 17_500; t += 100) {
      const frame = generator.generateFrame(t, t);
      expect(frame.landmarks).toHaveLength(33);
      expect(frame.landmarks[POSE_LANDMARK.LEFT_ANKLE].y).toBeGreaterThan(
        frame.landmarks[POSE_LANDMARK.LEFT_HIP].y,
      );
      expect(frame.landmarks[POSE_LANDMARK.RIGHT_ANKLE].y).toBeGreaterThan(
        frame.landmarks[POSE_LANDMARK.RIGHT_HIP].y,
      );
      const res = analyzer.analyzeFrame(frame);
      seenFootworkStates.add(res.footworkState);
      for (const cue of res.cues) {
        seenCueCategories.add(cue.category);
      }
    }

    const telemetry = analyzer.getTelemetry(17_500);
    expect(telemetry.totalPunches).toBeGreaterThanOrEqual(6);
    expect(telemetry.leftPunches).toBeGreaterThan(0);
    expect(telemetry.rightPunches).toBeGreaterThan(0);
    expect(telemetry.guardDropCount).toBeGreaterThanOrEqual(1);
    expect(telemetry.lullCount).toBeGreaterThanOrEqual(1);
    expect(telemetry.crossedFeetCount).toBeGreaterThanOrEqual(1);
    expect(telemetry.detectedStance).toBe('orthodox');
    expect(telemetry.footworkRating).not.toBe('untracked');
    expect(telemetry.footworkTrackedPercent).toBe(100);
    expect(seenCueCategories.has('guard')).toBe(true);
    expect(seenCueCategories.has('lull')).toBe(true);
    expect(seenCueCategories.has('footwork')).toBe(true);
    expect(seenFootworkStates.has('balanced')).toBe(true);
    expect(seenFootworkStates.has('crossed')).toBe(true);

    // renderDemoBoxerScene draws torso, head, and lower-body leg silhouettes cleanly
    const sceneStrokes: number[] = [];
    const demoCtx = {
      clearRect: () => {},
      fillRect: () => {},
      save: () => {},
      restore: () => {},
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      closePath: () => {},
      stroke: () => sceneStrokes.push(1),
      fill: () => {},
      arc: () => {},
      strokeStyle: '',
      fillStyle: '',
      lineWidth: 1,
      lineCap: 'butt',
    } as unknown as CanvasRenderingContext2D;
    const sampleFrame = generator.generateFrame(0, 500);
    renderDemoBoxerScene(demoCtx, sampleFrame.landmarks, 360, 480);
    // 3 ring ropes + 2 legs + torso + head = 7 stroke calls
    expect(sceneStrokes.length).toBeGreaterThanOrEqual(7);
  });
});

describe('PoseTracker, requestCameraStream & drawPoseOverlay', () => {
  it('initializes landmarker, ignores non-monotonic frames, handles errors, and draws upper + lower-body skeleton overlay', async () => {
    let closed = false;
    const fakeLandmarker: PoseLandmarkerLike = {
      detectForVideo() {
        const lms = new DemoPoseGenerator().generateFrame(0, 1000).landmarks;
        return {
          landmarks: [
            lms.map((l) => ({
              x: l.x,
              y: l.y,
              z: l.z,
              visibility: l.visibility ?? 1,
            })),
          ],
          worldLandmarks: [],
          close() {},
        };
      },
      close() {
        closed = true;
      },
    };

    const tracker = new PoseTracker({
      createLandmarker: async () => fakeLandmarker,
    });
    expect(await tracker.init()).toBe(true);
    expect(tracker.getStatus()).toBe('ready');

    const fakeVideo = {
      readyState: 4,
      videoWidth: 720,
      videoHeight: 1280,
    } as unknown as HTMLVideoElement;

    const frame = tracker.detectVideoFrame(fakeVideo, 100);
    expect(frame?.landmarks).toHaveLength(33);
    // Negative and non-monotonic timestamps ignored
    expect(tracker.detectVideoFrame(fakeVideo, -0.5)).toBeNull();
    expect(tracker.detectVideoFrame(fakeVideo, 100)).toBeNull();
    expect(tracker.detectVideoFrame(fakeVideo, 50)).toBeNull();

    // Draw overlay onto fake 2d context (including without setLineDash)
    const ops: string[] = [];
    let strokeCount = 0;
    const fakeCtx = {
      clearRect: () => ops.push('clear'),
      save: () => ops.push('save'),
      restore: () => ops.push('restore'),
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      stroke: () => {
        ops.push('stroke');
        strokeCount += 1;
      },
      arc: () => {},
      fill: () => ops.push('fill'),
      strokeStyle: '',
      fillStyle: '',
      lineWidth: 1,
      lineCap: 'butt',
    } as unknown as CanvasRenderingContext2D;

    if (frame) {
      drawPoseOverlay(fakeCtx, frame.landmarks, 360, 480, true);
      expect(ops).toContain('clear');
      expect(ops).toContain('stroke');
      expect(ops).toContain('fill');
      // 8 upper connections + 4 lower connections + 1 ankle base line = 13 strokes
      expect(strokeCount).toBe(13);
      expect(frame.landmarks[POSE_LANDMARK.NOSE]).toBeDefined();

      // When lower-body landmarks are hidden (< 0.35), only upper-body connections (8) are drawn
      strokeCount = 0;
      const waistUp = frame.landmarks.map((lm, idx) =>
        idx >= POSE_LANDMARK.LEFT_KNEE ? { ...lm, visibility: 0.1 } : lm,
      );
      drawPoseOverlay(fakeCtx, waistUp, 360, 480, true);
      expect(strokeCount).toBe(8);
    }

    tracker.dispose();
    expect(closed).toBe(true);
    expect(tracker.getStatus()).toBe('uninitialized');

    // Error state on init failure
    const failingTracker = new PoseTracker({
      createLandmarker: async () => {
        throw new Error('WASM load failed');
      },
    });
    expect(await failingTracker.init()).toBe(false);
    expect(failingTracker.getStatus()).toBe('error');
    expect(failingTracker.getErrorMessage()).toContain('Demo Mode');

    // Camera permission error produces guidance
    const denied = await requestCameraStream({
      getUserMedia: async () => {
        const err = new Error('Denied');
        err.name = 'NotAllowedError';
        throw err;
      },
    });
    expect(denied.stream).toBeNull();
    expect(denied.errorMessage).toContain('Demo Mode');
  });
});

describe('HybridVoiceAdapter', () => {
  beforeEach(() => {
    vi.stubEnv('BASE_URL', '/boxingmate/');
  });

  function createFakeAudioContext(options?: {
    decodeFn?: (buf: ArrayBuffer) => Promise<unknown>;
  }) {
    const sources: HybridAudioBufferSourceNodeLike[] = [];
    let resumed = 0;
    let closed = false;
    let startCount = 0;
    let stopCount = 0;

    const ctx: HybridAudioContextLike = {
      currentTime: 0,
      sampleRate: 44100,
      state: 'suspended',
      destination: {},
      async resume() {
        resumed += 1;
        (ctx as { state: string }).state = 'running';
      },
      async close() {
        closed = true;
      },
      createGain() {
        return {
          gain: { value: 0, setValueAtTime() {} },
          connect() {},
        };
      },
      createBuffer() {
        return {};
      },
      createBufferSource() {
        const src: HybridAudioBufferSourceNodeLike = {
          buffer: null,
          onended: null,
          connect() {},
          start() {
            startCount += 1;
          },
          stop() {
            stopCount += 1;
          },
          disconnect() {},
        };
        sources.push(src);
        return src;
      },
      decodeAudioData:
        options?.decodeFn ??
        (async () => ({
          duration: 0.5,
        })),
    };

    return {
      ctx,
      sources,
      getMetrics: () => ({ resumed, closed, startCount, stopCount }),
    };
  }

  function createFakeFallbackVoice() {
    const calls: string[] = [];
    let unlocked = 0;
    let stopped = 0;
    let disposed = false;

    const adapter: VoiceAdapter & { dispose(): void } = {
      id: 'fake-speech',
      isSupported: () => true,
      unlock() {
        unlocked += 1;
      },
      async speak(text) {
        calls.push(text);
      },
      stop() {
        stopped += 1;
      },
      dispose() {
        disposed = true;
      },
    };

    return {
      adapter,
      calls,
      getMetrics: () => ({ unlocked, stopped, disposed }),
    };
  }

  it('unlocks both Web Audio and fallback speech synchronously and plays /boxingmate/api/tts audio in auto mode', async () => {
    const audioRig = createFakeAudioContext();
    const fallbackRig = createFakeFallbackVoice();
    const fetchCalls: Array<{ url: string; body?: string }> = [];

    const fakeFetch: FetchLike = async (url, init) => {
      fetchCalls.push({ url, body: init?.body });
      return {
        ok: true,
        status: 200,
        json: async () => ({}),
        arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
      };
    };

    const adapter = new HybridVoiceAdapter({
      backend: 'auto',
      fetch: fakeFetch,
      fallbackAdapter: fallbackRig.adapter,
      createAudioContext: () => audioRig.ctx,
    });

    expect(adapter.isSupported()).toBe(true);
    adapter.unlock();
    expect(audioRig.getMetrics().resumed).toBe(1);
    expect(audioRig.getMetrics().startCount).toBe(1); // primer buffer
    expect(fallbackRig.getMetrics().unlocked).toBe(1);

    const speakPromise = adapter.speak('Snap that jab!', {
      persona: 'old_school_cornerman',
    });

    // Wait for fetch + decodeAudioData to schedule playback source
    await vi.waitFor(() => {
      expect(audioRig.sources).toHaveLength(2);
    });
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0].url).toBe('/boxingmate/api/tts');
    expect(JSON.parse(fetchCalls[0].body ?? '{}')).toMatchObject({
      text: 'Snap that jab!',
      persona: 'old_school_cornerman',
    });

    // Complete Web Audio source playback
    audioRig.sources[1].onended?.();
    await speakPromise;
    expect(fallbackRig.calls).toEqual([]);

    adapter.dispose();
    expect(audioRig.getMetrics().closed).toBe(true);
    expect(fallbackRig.getMetrics().disposed).toBe(true);
    expect(adapter.isSupported()).toBe(false);
  });

  it('falls back cleanly to WebSpeechVoiceAdapter on HTTP 503, network errors, and decode failures', async () => {
    const fallbackRig = createFakeFallbackVoice();

    // 1. 503 unconfigured server TTS
    const audioRig1 = createFakeAudioContext();
    const on503 = new HybridVoiceAdapter({
      backend: 'auto',
      fetch: async () => ({
        ok: false,
        status: 503,
        json: async () => ({ error: 'unconfigured' }),
      }),
      fallbackAdapter: fallbackRig.adapter,
      createAudioContext: () => audioRig1.ctx,
    });
    await on503.speak('Hands up!', { persona: 'default_male' });
    expect(fallbackRig.calls).toEqual(['Hands up!']);

    // 2. Network rejection
    const onOffline = new HybridVoiceAdapter({
      backend: 'auto',
      fetch: async () => {
        throw new Error('Offline');
      },
      fallbackAdapter: fallbackRig.adapter,
      createAudioContext: () => audioRig1.ctx,
    });
    await onOffline.speak('Move your head!', { persona: 'default_female' });
    expect(fallbackRig.calls).toEqual(['Hands up!', 'Move your head!']);

    // 3. decodeAudioData failure
    const failingDecodeRig = createFakeAudioContext({
      decodeFn: async () => {
        throw new Error('Corrupt MP3');
      },
    });
    const onDecodeErr = new HybridVoiceAdapter({
      backend: 'auto',
      fetch: async () => ({
        ok: true,
        status: 200,
        json: async () => ({}),
        arrayBuffer: async () => new ArrayBuffer(8),
      }),
      fallbackAdapter: fallbackRig.adapter,
      createAudioContext: () => failingDecodeRig.ctx,
    });
    await onDecodeErr.speak('Finish strong!', { persona: 'calm_technician' });
    expect(fallbackRig.calls).toEqual([
      'Hands up!',
      'Move your head!',
      'Finish strong!',
    ]);
  });

  it('respects browser and custom backend routing modes', async () => {
    const audioRig = createFakeAudioContext();
    const fallbackRig = createFakeFallbackVoice();
    const fetchUrls: string[] = [];

    const fakeFetch: FetchLike = async (url) => {
      fetchUrls.push(url);
      return {
        ok: true,
        status: 200,
        json: async () => ({}),
        arrayBuffer: async () => new ArrayBuffer(4),
      };
    };

    // Browser mode skips HTTP TTS completely even when persona is 'custom' with customEndpoint
    const browserOnly = new HybridVoiceAdapter({
      backend: 'browser',
      customEndpoint: 'https://tts.example.com/speak',
      fetch: fakeFetch,
      fallbackAdapter: fallbackRig.adapter,
      createAudioContext: () => audioRig.ctx,
    });
    await browserOnly.speak('Browser only cue', {
      persona: 'custom',
      customEndpoint: 'https://tts.example.com/speak',
    });
    expect(fetchUrls).toEqual([]);
    expect(fallbackRig.calls).toEqual(['Browser only cue']);

    // Auto mode routes persona === 'custom' to customEndpoint when valid, and default personas to /boxingmate/api/tts
    const autoWithCustom = new HybridVoiceAdapter({
      backend: 'auto',
      customEndpoint: 'https://auto-custom.example.com/tts',
      fetch: fakeFetch,
      fallbackAdapter: fallbackRig.adapter,
      createAudioContext: () => audioRig.ctx,
    });
    const pAutoDefault = autoWithCustom.speak('Default persona cue', {
      persona: 'default_male',
    });
    await vi.waitFor(() => {
      expect(audioRig.sources).toHaveLength(1);
    });
    audioRig.sources[0].onended?.();
    await pAutoDefault;

    const pAutoCustom = autoWithCustom.speak('Custom persona cue', {
      persona: 'custom',
    });
    await vi.waitFor(() => {
      expect(audioRig.sources).toHaveLength(2);
    });
    audioRig.sources[1].onended?.();
    await pAutoCustom;
    expect(fetchUrls).toEqual([
      '/boxingmate/api/tts',
      'https://auto-custom.example.com/tts',
    ]);

    // Custom mode posts to customEndpoint (never /boxingmate/api/tts) for any persona
    fetchUrls.length = 0;
    const customMode = new HybridVoiceAdapter({
      backend: 'custom',
      customEndpoint: 'https://custom-tts.example.com/v1/speak',
      fetch: fakeFetch,
      fallbackAdapter: fallbackRig.adapter,
      createAudioContext: () => audioRig.ctx,
    });
    const p = customMode.speak('Custom voice test', {
      persona: 'default_female',
    });
    await vi.waitFor(() => {
      expect(audioRig.sources).toHaveLength(3);
    });
    audioRig.sources[2].onended?.();
    await p;
    expect(fetchUrls).toEqual(['https://custom-tts.example.com/v1/speak']);

    // Explicit endpoint override remains injectable for tests or custom base paths
    fetchUrls.length = 0;
    const overriddenEndpoint = new HybridVoiceAdapter({
      backend: 'auto',
      endpoint: '/custom-prefix/api/tts',
      fetch: fakeFetch,
      fallbackAdapter: fallbackRig.adapter,
      createAudioContext: () => audioRig.ctx,
    });
    const pOverride = overriddenEndpoint.speak('Override endpoint test', {
      persona: 'default_male',
    });
    await vi.waitFor(() => {
      expect(audioRig.sources).toHaveLength(4);
    });
    audioRig.sources[3].onended?.();
    await pOverride;
    expect(fetchUrls).toEqual(['/custom-prefix/api/tts']);

    // Root BASE_URL='/' resolves default endpoint to /api/tts
    fetchUrls.length = 0;
    vi.stubEnv('BASE_URL', '/');
    const rootBaseAdapter = new HybridVoiceAdapter({
      backend: 'auto',
      fetch: fakeFetch,
      fallbackAdapter: fallbackRig.adapter,
      createAudioContext: () => audioRig.ctx,
    });
    const pRootBase = rootBaseAdapter.speak('Root base test', {
      persona: 'default_male',
    });
    await vi.waitFor(() => {
      expect(audioRig.sources).toHaveLength(5);
    });
    audioRig.sources[4].onended?.();
    await pRootBase;
    expect(fetchUrls).toEqual(['/api/tts']);
  });

  it('guards against stop() and interrupt races across fetch, decodeAudioData, and active source playback', async () => {
    const fallbackRig = createFakeFallbackVoice();

    // 1. stop() during signal-ignoring fetch must NOT decode or fall back
    let resolveFetch!: (val: {
      ok: boolean;
      status: number;
      json: () => Promise<unknown>;
      arrayBuffer: () => Promise<ArrayBuffer>;
    }) => void;
    const audioRig1 = createFakeAudioContext();
    const adapter1 = new HybridVoiceAdapter({
      backend: 'auto',
      fetch: () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        }),
      fallbackAdapter: fallbackRig.adapter,
      createAudioContext: () => audioRig1.ctx,
    });

    const pFetch = adapter1.speak('Stale fetch');
    adapter1.stop();
    resolveFetch({
      ok: true,
      status: 200,
      json: async () => ({}),
      arrayBuffer: async () => new ArrayBuffer(4),
    });
    await pFetch;
    expect(audioRig1.sources).toHaveLength(0);
    expect(fallbackRig.calls).toEqual([]);

    // 2. stop() during pending decodeAudioData must NOT start playback or fall back
    let resolveDecode!: (buf: unknown) => void;
    const audioRig2 = createFakeAudioContext({
      decodeFn: () =>
        new Promise((resolve) => {
          resolveDecode = resolve;
        }),
    });
    const adapter2 = new HybridVoiceAdapter({
      backend: 'auto',
      fetch: async () => ({
        ok: true,
        status: 200,
        json: async () => ({}),
        arrayBuffer: async () => new ArrayBuffer(4),
      }),
      fallbackAdapter: fallbackRig.adapter,
      createAudioContext: () => audioRig2.ctx,
    });

    const pDecode = adapter2.speak('Stale decode');
    await vi.waitFor(() => {
      expect(resolveDecode).toBeDefined();
    });
    adapter2.stop();
    resolveDecode({ duration: 1 });
    await pDecode;
    expect(audioRig2.getMetrics().startCount).toBe(0);
    expect(fallbackRig.calls).toEqual([]);

    // 3. Interrupting active AudioBufferSourceNode stops it immediately and plays replacement
    const audioRig3 = createFakeAudioContext();
    const adapter3 = new HybridVoiceAdapter({
      backend: 'auto',
      fetch: async () => ({
        ok: true,
        status: 200,
        json: async () => ({}),
        arrayBuffer: async () => new ArrayBuffer(4),
      }),
      fallbackAdapter: fallbackRig.adapter,
      createAudioContext: () => audioRig3.ctx,
    });

    const pFirst = adapter3.speak('First');
    await vi.waitFor(() => {
      expect(audioRig3.sources).toHaveLength(1);
    });
    const pSecond = adapter3.speak('Second', { interrupt: true });
    await pFirst;
    expect(audioRig3.getMetrics().stopCount).toBe(1);
    await vi.waitFor(() => {
      expect(audioRig3.sources).toHaveLength(2);
    });
    audioRig3.sources[1].onended?.();
    await pSecond;
    expect(fallbackRig.calls).toEqual([]);
  });

  it('routes voiceProfileId with X-Boxing-Mate-Pin to /api/tts even for custom persona, invokes onUnauthorized on 401, and falls back to Web Speech', async () => {
    const calls: Array<{ url: string; headers?: Record<string, string>; body?: string }> = [];
    const fallbackRig = createFakeFallbackVoice();
    const audioRig = createFakeAudioContext();
    const onUnauthorized = vi.fn();

    let responseStatus = 200;
    const adapter = new HybridVoiceAdapter({
      backend: 'auto',
      customEndpoint: 'https://custom-legacy.example.com/tts',
      getVoiceProfileId: () => 'vp_0123456789abcdef',
      getAccessPin: () => '4829',
      onUnauthorized,
      fetch: async (url, init) => {
        calls.push({ url, headers: init?.headers, body: init?.body });
        return {
          ok: responseStatus === 200,
          status: responseStatus,
          json: async () => ({}),
          arrayBuffer: async () => new ArrayBuffer(8),
        };
      },
      fallbackAdapter: fallbackRig.adapter,
      createAudioContext: () => audioRig.ctx,
    });

    const p1 = adapter.speak('Snap the jab!', { persona: 'custom' });
    await vi.waitFor(() => expect(audioRig.sources).toHaveLength(1));
    audioRig.sources[0].onended?.();
    await p1;

    expect(calls[0].url).toBe('/boxingmate/api/tts');
    expect(calls[0].headers?.['X-Boxing-Mate-Pin']).toBe('4829');
    expect(JSON.parse(calls[0].body ?? '{}').voiceProfileId).toBe(
      'vp_0123456789abcdef',
    );
    expect(fallbackRig.calls).toEqual([]);

    // 401 clears PIN via onUnauthorized and falls back to Web Speech
    responseStatus = 401;
    await adapter.speak('Keep hands up!', { persona: 'custom' });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(fallbackRig.calls).toEqual(['Keep hands up!']);

    // 503 also falls back cleanly to Web Speech
    responseStatus = 503;
    await adapter.speak('Slip left!', { persona: 'custom' });
    expect(fallbackRig.calls).toEqual(['Keep hands up!', 'Slip left!']);
  });
});

describe('VoiceSampleRecorder & voiceApi helpers', () => {
  it('captures audio with MIME fallback, ticks elapsed timer, auto-stops at maxDurationSeconds, stops mic tracks, and revokes ObjectURLs', async () => {
    vi.useFakeTimers();
    let now = 1000;
    const stopTrack = vi.fn();
    const fakeStream = {
      getTracks: () => [{ stop: stopTrack }],
    } as unknown as MediaStream;

    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    const urlApi = {
      createObjectURL: () => {
        const u = `blob:voice-${createdUrls.length + 1}`;
        createdUrls.push(u);
        return u;
      },
      revokeObjectURL: (u: string) => {
        revokedUrls.push(u);
      },
    };

    const ticks: number[] = [];
    let autoStoppedResult: unknown = undefined;
    let activeRecorder: MediaRecorderLike | null = null;

    const recorder = new VoiceSampleRecorder({
      getUserMedia: async () => fakeStream,
      isTypeSupported: (mime) => mime === 'audio/mp4',
      createRecorder: () => {
        const instance: MediaRecorderLike = {
          state: 'inactive',
          mimeType: 'audio/mp4',
          ondataavailable: null,
          onstop: null,
          onerror: null,
          start() {
            (instance as { state: string }).state = 'recording';
            instance.ondataavailable?.({
              data: new Blob([new Uint8Array(1200)], { type: 'audio/mp4' }),
            });
          },
          stop() {
            (instance as { state: string }).state = 'inactive';
            instance.onstop?.();
          },
        };
        activeRecorder = instance;
        return instance;
      },
      urlApi,
      maxDurationSeconds: 2,
      nowMs: () => now,
      onTick: (sec) => ticks.push(sec),
      onAutoStop: (res) => {
        autoStoppedResult = res;
      },
    });

    const startRes = await recorder.start();
    expect(startRes.ok).toBe(true);
    expect(recorder.isRecording()).toBe(true);
    expect(activeRecorder).not.toBeNull();

    now += 1000;
    await vi.advanceTimersByTimeAsync(1000);
    expect(ticks.some((t) => t >= 1)).toBe(true);

    // Trigger auto-stop at 2s
    now += 1000;
    await vi.advanceTimersByTimeAsync(1000);
    expect(autoStoppedResult).toMatchObject({
      mimeType: 'audio/mp4',
      durationSeconds: 2,
      previewUrl: 'blob:voice-1',
    });
    expect(stopTrack).toHaveBeenCalledTimes(1);

    // Dispose revokes preview URL
    recorder.dispose();
    expect(revokedUrls).toEqual(['blob:voice-1']);
  });

  it('handles stop timeout, late-resolved getUserMedia cancellation, permission errors, and blobToBase64', async () => {
    vi.useFakeTimers();

    // 1. Permission error mapping
    const denied = new VoiceSampleRecorder({
      getUserMedia: async () => {
        const err = new Error('denied');
        err.name = 'NotAllowedError';
        throw err;
      },
      createRecorder: () => ({} as MediaRecorderLike),
      urlApi: null,
    });
    const deniedRes = await denied.start();
    expect(deniedRes.ok).toBe(false);
    expect(deniedRes.errorMessage).toContain('permission denied');

    // 2. Late getUserMedia stream after cancel() stops tracks immediately
    let resolveLate!: (stream: MediaStream) => void;
    const lateStop = vi.fn();
    const lateRecorder = new VoiceSampleRecorder({
      getUserMedia: () =>
        new Promise<MediaStream>((resolve) => {
          resolveLate = resolve;
        }),
      createRecorder: () => ({} as MediaRecorderLike),
      urlApi: null,
    });
    const pendingStart = lateRecorder.start();
    lateRecorder.cancel();
    resolveLate({ getTracks: () => [{ stop: lateStop }] } as unknown as MediaStream);
    expect((await pendingStart).ok).toBe(false);
    expect(lateStop).toHaveBeenCalledTimes(1);

    // 3. Hung recorder.stop() settles within stopTimeoutMs and stops mic tracks
    const hangStop = vi.fn();
    const hangRecorder = new VoiceSampleRecorder({
      getUserMedia: async () =>
        ({ getTracks: () => [{ stop: hangStop }] }) as unknown as MediaStream,
      createRecorder: () => {
        const instance: MediaRecorderLike = {
          state: 'inactive',
          ondataavailable: null,
          onstop: null,
          onerror: null,
          start() {
            (instance as { state: string }).state = 'recording';
          },
          stop() {
            // Never fires onstop
          },
        };
        return instance;
      },
      stopTimeoutMs: 500,
      urlApi: null,
    });
    await hangRecorder.start();
    const stopPromise = hangRecorder.stop();
    await vi.advanceTimersByTimeAsync(500);
    expect(await stopPromise).toBeNull();
    expect(hangStop).toHaveBeenCalledTimes(1);

    // 4. blobToBase64 encodes raw base64 without data URL prefix
    const b64 = await blobToBase64(new Blob(['hello'], { type: 'audio/wav' }));
    expect(b64).toBe(btoa('hello'));

    // 5. normalizeVoiceProfile accepts both server and summary field names; isAdminPathname handles prefixed & stripped paths
    expect(
      normalizeVoiceProfile({
        id: 'vp_0123456789abcdef',
        name: 'Coach A',
        mimeType: 'audio/webm',
        sizeBytes: 2048,
        durationSeconds: 12,
        createdAt: '2026-12-20T00:00:00.000Z',
        prewarmedCount: 17,
      }),
    ).toEqual({
      id: 'vp_0123456789abcdef',
      name: 'Coach A',
      sampleMimeType: 'audio/webm',
      sampleSizeBytes: 2048,
      sampleDurationSeconds: 12,
      createdAt: '2026-12-20T00:00:00.000Z',
      prewarmedCount: 17,
    });
    expect(normalizeVoiceProfile({ id: '../bad', name: 'Bad' })).toBeNull();
    expect(isAdminPathname('/boxingmate/admin')).toBe(true);
    expect(isAdminPathname('/boxingmate/admin/')).toBe(true);
    expect(isAdminPathname('/admin')).toBe(true);
    expect(isAdminPathname('/boxingmate/')).toBe(false);
  });

  it('never leaks X-Boxing-Mate-Pin or fires onUnauthorized when HybridVoiceAdapter targets external custom endpoints', async () => {
    const seen: Array<{ url: string; pin?: string }> = [];
    const onUnauthorized = vi.fn();
    const fallbackAdapter: VoiceAdapter = {
      id: 'fake-speech',
      isSupported: () => true,
      unlock() {},
      async speak() {},
      stop() {},
    };

    const customAdapter = new HybridVoiceAdapter({
      backend: 'custom',
      customEndpoint: 'https://thirdparty.example.com/tts',
      getAccessPin: () => 'SECRET-MAC-PIN-4829',
      onUnauthorized,
      fetch: async (url, init) => {
        seen.push({ url, pin: init?.headers?.['X-Boxing-Mate-Pin'] });
        return { ok: false, status: 401, json: async () => ({}) };
      },
      fallbackAdapter,
    });
    await customAdapter.speak('Jab!');

    const autoCustomAdapter = new HybridVoiceAdapter({
      backend: 'auto',
      customEndpoint: 'https://thirdparty.example.com/auto-tts',
      getAccessPin: () => 'SECRET-MAC-PIN-4829',
      onUnauthorized,
      fetch: async (url, init) => {
        seen.push({ url, pin: init?.headers?.['X-Boxing-Mate-Pin'] });
        return { ok: false, status: 401, json: async () => ({}) };
      },
      fallbackAdapter,
    });
    await autoCustomAdapter.speak('Cross!', { persona: 'custom' });

    expect(seen).toEqual([
      { url: 'https://thirdparty.example.com/tts', pin: undefined },
      { url: 'https://thirdparty.example.com/auto-tts', pin: undefined },
    ]);
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('recovers cleanly across consecutive recordings when stop() fires onstop or throws synchronously, and ignores stale start() rejections', async () => {
    // 1. Synchronous onstop does not stick stopPromise
    let streamIdx = 0;
    const trackStops = [vi.fn(), vi.fn()];
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    const syncRecorder = new VoiceSampleRecorder({
      getUserMedia: async () => {
        const idx = streamIdx++;
        return { getTracks: () => [{ stop: trackStops[idx] }] } as unknown as MediaStream;
      },
      createRecorder: () => {
        const instance: MediaRecorderLike = {
          state: 'inactive',
          mimeType: 'audio/webm',
          ondataavailable: null,
          onstop: null,
          onerror: null,
          start() {
            (instance as { state: string }).state = 'recording';
            instance.ondataavailable?.({
              data: new Blob([new Uint8Array(1200)], { type: 'audio/webm' }),
            });
          },
          stop() {
            (instance as { state: string }).state = 'inactive';
            instance.onstop?.();
          },
        };
        return instance;
      },
      urlApi: {
        createObjectURL: () => {
          const url = `blob:sync-${createdUrls.length + 1}`;
          createdUrls.push(url);
          return url;
        },
        revokeObjectURL: (u) => {
          revokedUrls.push(u);
        },
      },
    });

    await syncRecorder.start();
    const first = await syncRecorder.stop();
    await syncRecorder.start();
    const second = await syncRecorder.stop();

    expect(first?.previewUrl).toBe('blob:sync-1');
    expect(second?.previewUrl).toBe('blob:sync-2');
    expect(syncRecorder.isRecording()).toBe(false);
    expect(trackStops[0]).toHaveBeenCalledTimes(1);
    expect(trackStops[1]).toHaveBeenCalledTimes(1);
    expect(revokedUrls).toContain('blob:sync-1');
    syncRecorder.dispose();

    // 2. Synchronous throw inside recorder.stop() also clears stopPromise cleanly
    const throwStopTrack = [vi.fn(), vi.fn()];
    let throwIdx = 0;
    const throwRecorder = new VoiceSampleRecorder({
      getUserMedia: async () => {
        const idx = throwIdx++;
        return { getTracks: () => [{ stop: throwStopTrack[idx] }] } as unknown as MediaStream;
      },
      createRecorder: () => {
        const instance: MediaRecorderLike = {
          state: 'inactive',
          ondataavailable: null,
          onstop: null,
          onerror: null,
          start() {
            (instance as { state: string }).state = 'recording';
          },
          stop() {
            throw new Error('boom');
          },
        };
        return instance;
      },
      urlApi: null,
    });
    await throwRecorder.start();
    expect(await throwRecorder.stop()).toBeNull();
    await throwRecorder.start();
    expect(await throwRecorder.stop()).toBeNull();
    expect(throwStopTrack[0]).toHaveBeenCalledTimes(1);
    expect(throwStopTrack[1]).toHaveBeenCalledTimes(1);

    // 3. Stale start(A) rejection after cancel() + start(B) never clobbers B's starting lock
    let rejectA!: (err: Error) => void;
    let resolveB!: (stream: MediaStream) => void;
    let gumCalls = 0;
    const staleRecorder = new VoiceSampleRecorder({
      getUserMedia: () => {
        gumCalls += 1;
        if (gumCalls === 1) {
          return new Promise<MediaStream>((_resolve, reject) => {
            rejectA = reject;
          });
        }
        return new Promise<MediaStream>((resolve) => {
          resolveB = resolve;
        });
      },
      createRecorder: () => ({
        state: 'inactive',
        ondataavailable: null,
        onstop: null,
        onerror: null,
        start() {},
        stop() {},
      }),
      urlApi: null,
    });

    const pA = staleRecorder.start();
    staleRecorder.cancel();
    const pB = staleRecorder.start();
    rejectA(new Error('stale rejection'));
    await pA;

    // While B is still pending, calling start() (C) must NOT open a 3rd getUserMedia call
    const pC = staleRecorder.start();
    expect(gumCalls).toBe(2);
    expect((await pC).ok).toBe(true);

    const stopB = vi.fn();
    resolveB({ getTracks: () => [{ stop: stopB }] } as unknown as MediaStream);
    await pB;
    staleRecorder.dispose();
    expect(stopB).toHaveBeenCalledTimes(1);
  });
});
