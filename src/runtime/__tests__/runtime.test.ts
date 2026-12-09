import { afterEach, describe, expect, it, vi } from 'vitest';
import { BoxingAnalyzer } from '../../core/analyzer';
import { POSE_LANDMARK } from '../../core/types';
import { DemoPoseGenerator } from '../demoPoseGenerator';
import {
  PoseTracker,
  drawPoseOverlay,
  requestCameraStream,
  type PoseLandmarkerLike,
} from '../poseTracker';
import { RoundRecorder, type MediaRecorderLike } from '../recorder';
import { WakeLockManager, type WakeLockSentinelLike } from '../wakeLock';
import { WebAudioBell, type AudioContextLike } from '../webAudioBell';
import {
  WebSpeechVoiceAdapter,
  type SpeechSynthesisLike,
  type SpeechUtteranceLike,
} from '../webSpeechVoice';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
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
  it('generates deterministic 33-landmark choreography producing punches, guard drop, and lull', () => {
    const generator = new DemoPoseGenerator();
    const analyzer = new BoxingAnalyzer({ roundDurationSeconds: 60 });

    const seenCueCategories = new Set<string>();
    for (let t = 0; t <= 17_500; t += 100) {
      const frame = generator.generateFrame(t, t);
      expect(frame.landmarks).toHaveLength(33);
      const cues = analyzer.processFrame(frame);
      for (const cue of cues) {
        seenCueCategories.add(cue.category);
      }
    }

    const telemetry = analyzer.getTelemetry(17_500);
    expect(telemetry.totalPunches).toBeGreaterThanOrEqual(6);
    expect(telemetry.leftPunches).toBeGreaterThan(0);
    expect(telemetry.rightPunches).toBeGreaterThan(0);
    expect(telemetry.guardDropCount).toBeGreaterThanOrEqual(1);
    expect(telemetry.lullCount).toBeGreaterThanOrEqual(1);
    expect(seenCueCategories.has('guard')).toBe(true);
    expect(seenCueCategories.has('lull')).toBe(true);
  });
});

describe('PoseTracker, requestCameraStream & drawPoseOverlay', () => {
  it('initializes landmarker, ignores non-monotonic frames, handles errors, and draws skeleton overlay', async () => {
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

    // Draw overlay onto fake 2d context
    const ops: string[] = [];
    const fakeCtx = {
      clearRect: () => ops.push('clear'),
      save: () => ops.push('save'),
      restore: () => ops.push('restore'),
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      stroke: () => ops.push('stroke'),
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
      expect(frame.landmarks[POSE_LANDMARK.NOSE]).toBeDefined();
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
