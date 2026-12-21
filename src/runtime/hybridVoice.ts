import { isRelativeBackendEndpoint, resolveAppPath } from '../core/apiPath';
import { sanitizeCustomVoiceEndpoint } from '../core/settings';
import {
  isValidVoiceProfileId,
  type FetchLike,
  type VoiceAdapter,
  type VoiceBackend,
  type VoicePersonaId,
  type VoiceSpeakOptions,
} from '../core/types';
import { HttpTtsVoiceAdapter } from '../core/voice';
import { WebSpeechVoiceAdapter } from './webSpeechVoice';

export interface HybridAudioBufferSourceNodeLike {
  buffer: unknown;
  onended?: (() => void) | null;
  connect(destination: unknown): void;
  start(when?: number): void;
  stop?(when?: number): void;
  disconnect?(): void;
}

export interface HybridAudioContextLike {
  readonly currentTime: number;
  readonly sampleRate: number;
  readonly state: AudioContextState | string;
  readonly destination: unknown;
  resume(): Promise<void> | void;
  close(): Promise<void> | void;
  createGain?(): {
    gain: {
      value: number;
      setValueAtTime(value: number, startTime: number): void;
    };
    connect(destination: unknown): void;
  };
  createBuffer?(
    numberOfChannels: number,
    length: number,
    sampleRate: number,
  ): unknown;
  createBufferSource(): HybridAudioBufferSourceNodeLike;
  decodeAudioData(audioData: ArrayBuffer): Promise<unknown>;
}

export interface HybridVoiceAdapterOptions {
  backend?: VoiceBackend;
  endpoint?: string;
  customEndpoint?: string;
  getVoiceProfileId?: () => string | null;
  getAccessPin?: () => string | null;
  onUnauthorized?: () => void;
  fetch?: FetchLike;
  timeoutMs?: number;
  maxAudioPlayWaitMs?: number;
  fallbackAdapter?: VoiceAdapter;
  createAudioContext?: () => HybridAudioContextLike | null;
}

const DEFAULT_PLAYBACK_WAIT_MS = 30_000;

function defaultCreateAudioContext(): HybridAudioContextLike | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (typeof ctor !== 'function') {
    return null;
  }
  try {
    return new ctor() as unknown as HybridAudioContextLike;
  } catch {
    return null;
  }
}

function hasAudioContextSupport(
  createContext: () => HybridAudioContextLike | null,
): boolean {
  if (createContext !== defaultCreateAudioContext) {
    return true;
  }
  if (typeof window === 'undefined') {
    return false;
  }
  return (
    typeof window.AudioContext === 'function' ||
    typeof (window as unknown as { webkitAudioContext?: unknown })
      .webkitAudioContext === 'function'
  );
}

/**
 * Browser `VoiceAdapter` combining HTTP TTS (defaulting to base-aware `/boxingmate/api/tts` or custom endpoint) + Web Audio API
 * buffer playback with automatic fallback to `WebSpeechVoiceAdapter` and generation-guarded `stop()`.
 */
export class HybridVoiceAdapter implements VoiceAdapter {
  readonly id = 'hybrid';

  private readonly backend: VoiceBackend;
  private readonly defaultEndpoint: string;
  private readonly customEndpoint: string;
  private readonly getVoiceProfileId?: () => string | null;
  private readonly getAccessPin?: () => string | null;
  private readonly onUnauthorized?: () => void;
  private readonly fetchFn?: FetchLike;
  private readonly timeoutMs?: number;
  private readonly maxAudioPlayWaitMs: number;
  private readonly fallbackAdapter: VoiceAdapter;
  private readonly createContext: () => HybridAudioContextLike | null;

  private ctx: HybridAudioContextLike | null = null;
  private audioUnlocked = false;
  private disposed = false;
  private playbackGeneration = 0;
  private activeHttpAdapters = new Set<HttpTtsVoiceAdapter>();
  private activePlaybackStops = new Set<() => void>();

  constructor(options?: HybridVoiceAdapterOptions) {
    this.backend = options?.backend ?? 'auto';
    this.defaultEndpoint = sanitizeCustomVoiceEndpoint(
      options?.endpoint ??
        resolveAppPath('api/tts', import.meta.env?.BASE_URL),
    );
    this.customEndpoint = sanitizeCustomVoiceEndpoint(
      options?.customEndpoint ?? '',
    );
    this.getVoiceProfileId = options?.getVoiceProfileId;
    this.getAccessPin = options?.getAccessPin;
    this.onUnauthorized = options?.onUnauthorized;

    this.fetchFn = options?.fetch;
    this.timeoutMs = options?.timeoutMs;
    this.maxAudioPlayWaitMs =
      typeof options?.maxAudioPlayWaitMs === 'number' &&
      Number.isFinite(options.maxAudioPlayWaitMs) &&
      options.maxAudioPlayWaitMs > 0
        ? options.maxAudioPlayWaitMs
        : DEFAULT_PLAYBACK_WAIT_MS;
    this.fallbackAdapter =
      options?.fallbackAdapter ?? new WebSpeechVoiceAdapter();
    this.createContext =
      options?.createAudioContext ?? defaultCreateAudioContext;
  }

  isSupported(): boolean {
    if (this.disposed) {
      return false;
    }
    const endpointConfigured =
      this.backend === 'custom'
        ? this.customEndpoint !== ''
        : this.backend === 'auto'
          ? this.defaultEndpoint !== '' || this.customEndpoint !== ''
          : false;
    const httpAvailable =
      endpointConfigured &&
      hasAudioContextSupport(this.createContext) &&
      (Boolean(this.fetchFn) || typeof globalThis.fetch === 'function');
    return httpAvailable || this.fallbackAdapter.isSupported();
  }

  private ensureContext(): HybridAudioContextLike | null {
    if (this.disposed) {
      return null;
    }
    if (this.ctx === null) {
      this.ctx = this.createContext();
    }
    return this.ctx;
  }

  /**
   * Synchronously unlocks both Web Audio and Web Speech inside a user tap gesture.
   */
  unlock(): void {
    if (this.disposed) {
      return;
    }
    if (this.backend !== 'browser') {
      const ctx = this.ensureContext();
      if (ctx) {
        try {
          if (ctx.state === 'suspended') {
            void Promise.resolve(ctx.resume()).catch(() => {});
          }
          if (
            !this.audioUnlocked &&
            typeof ctx.createBuffer === 'function' &&
            typeof ctx.createGain === 'function'
          ) {
            const buffer = ctx.createBuffer(1, 1, ctx.sampleRate || 22050);
            const source = ctx.createBufferSource();
            const gain = ctx.createGain();
            gain.gain.setValueAtTime(0.0001, ctx.currentTime);
            source.buffer = buffer;
            source.connect(gain);
            gain.connect(ctx.destination);
            source.start(ctx.currentTime);
            this.audioUnlocked = true;
          }
        } catch {
          // Ignore Web Audio autoplay restrictions gracefully
        }
      }
    }

    try {
      void Promise.resolve(this.fallbackAdapter.unlock()).catch(() => {});
    } catch {
      // Ignore fallback unlock errors
    }
  }

  private resolveSpeakEndpoint(
    persona?: VoicePersonaId,
    overrideCustomEndpoint?: string,
    activeProfileId?: string | null,
  ): string | null {
    if (this.backend === 'browser') {
      return null;
    }
    const cleanOverride = sanitizeCustomVoiceEndpoint(
      overrideCustomEndpoint ?? '',
    );
    const cleanCustom =
      cleanOverride !== '' ? cleanOverride : this.customEndpoint;

    if (this.backend === 'custom') {
      return cleanCustom !== '' ? cleanCustom : null;
    }
    if (activeProfileId) {
      return this.defaultEndpoint !== '' ? this.defaultEndpoint : null;
    }
    if (persona === 'custom' && cleanCustom !== '') {
      return cleanCustom;
    }
    return this.defaultEndpoint !== '' ? this.defaultEndpoint : null;
  }

  private async decodeAndPlay(
    audio: ArrayBuffer,
    generation: number,
  ): Promise<void> {
    if (this.disposed || generation !== this.playbackGeneration) {
      return;
    }

    const ctx = this.ensureContext();
    if (!ctx || typeof ctx.decodeAudioData !== 'function') {
      throw new Error('Web Audio decodeAudioData is unavailable.');
    }

    if (ctx.state === 'suspended') {
      await Promise.resolve(ctx.resume()).catch(() => {});
      if (this.disposed || generation !== this.playbackGeneration) {
        return;
      }
    }

    const bufferCopy =
      typeof audio.slice === 'function' ? audio.slice(0) : audio;
    const decoded = await ctx.decodeAudioData(bufferCopy);
    if (this.disposed || generation !== this.playbackGeneration) {
      return;
    }
    if (!decoded) {
      throw new Error('Decoded audio buffer was empty.');
    }

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
      let source: HybridAudioBufferSourceNodeLike;

      const finish = (stopNode: boolean) => {
        if (settled) {
          return;
        }
        settled = true;
        if (timeoutHandle !== undefined) {
          clearTimeout(timeoutHandle);
        }
        this.activePlaybackStops.delete(cancelPlayback);
        if (source) {
          source.onended = null;
          if (stopNode) {
            try {
              source.stop?.(0);
            } catch {
              // Ignore already-stopped source errors
            }
          }
          try {
            source.disconnect?.();
          } catch {
            // Ignore disconnect errors
          }
        }
        resolve();
      };

      const cancelPlayback = () => finish(true);

      try {
        source = ctx.createBufferSource();
        source.buffer = decoded;
        source.connect(ctx.destination);
        source.onended = () => finish(false);
        this.activePlaybackStops.add(cancelPlayback);

        const durationSec = (decoded as { duration?: unknown }).duration;
        const waitMs =
          typeof durationSec === 'number' &&
          Number.isFinite(durationSec) &&
          durationSec > 0
            ? Math.min(
                this.maxAudioPlayWaitMs,
                Math.ceil(durationSec * 1000) + 2000,
              )
            : this.maxAudioPlayWaitMs;
        timeoutHandle = setTimeout(() => finish(true), waitMs);

        if (this.disposed || generation !== this.playbackGeneration) {
          finish(true);
          return;
        }

        source.start(0);
      } catch (err) {
        settled = true;
        if (timeoutHandle !== undefined) {
          clearTimeout(timeoutHandle);
        }
        this.activePlaybackStops.delete(cancelPlayback);
        reject(err);
      }
    });
  }

  async speak(text: string, options?: VoiceSpeakOptions): Promise<void> {
    if (this.disposed) {
      return;
    }
    const trimmed = text.trim();
    if (trimmed === '') {
      return;
    }

    if (options?.interrupt !== false) {
      this.stop();
    }

    const myGeneration = this.playbackGeneration;
    const rawProfileId =
      options?.voiceProfileId !== undefined
        ? options.voiceProfileId
        : this.getVoiceProfileId?.() ?? null;
    const activeProfileId = isValidVoiceProfileId(rawProfileId)
      ? rawProfileId
      : null;

    const endpoint = this.resolveSpeakEndpoint(
      options?.persona,
      options?.customEndpoint,
      activeProfileId,
    );

    if (endpoint !== null) {
      let playedHttpAudio = false;
      const allowPinAuth = isRelativeBackendEndpoint(endpoint);
      const httpAdapter = new HttpTtsVoiceAdapter({
        endpoint,
        getAccessPin: allowPinAuth ? this.getAccessPin : undefined,
        onUnauthorized: allowPinAuth ? this.onUnauthorized : undefined,
        fetch: this.fetchFn,
        timeoutMs: this.timeoutMs,
        onAudioPayload: async (audio) => {
          if (this.disposed || myGeneration !== this.playbackGeneration) {
            return;
          }
          await this.decodeAndPlay(audio, myGeneration);
          playedHttpAudio = true;
        },
      });
      this.activeHttpAdapters.add(httpAdapter);

      try {
        await httpAdapter.speak(trimmed, {
          ...options,
          customEndpoint: undefined,
          voiceProfileId: activeProfileId,
          interrupt: false,
        });
        if (
          playedHttpAudio ||
          this.disposed ||
          myGeneration !== this.playbackGeneration
        ) {
          return;
        }
      } catch {
        if (this.disposed || myGeneration !== this.playbackGeneration) {
          return;
        }
      } finally {
        this.activeHttpAdapters.delete(httpAdapter);
      }
    }

    if (this.disposed || myGeneration !== this.playbackGeneration) {
      return;
    }

    await this.fallbackAdapter.speak(trimmed, options);
  }

  stop(): void {
    this.playbackGeneration += 1;

    const httpAdapters = Array.from(this.activeHttpAdapters);
    this.activeHttpAdapters.clear();
    for (const adapter of httpAdapters) {
      adapter.stop();
    }

    const stops = Array.from(this.activePlaybackStops);
    this.activePlaybackStops.clear();
    for (const cancel of stops) {
      cancel();
    }

    try {
      this.fallbackAdapter.stop();
    } catch {
      // Ignore fallback stop errors
    }
  }

  dispose(): void {
    this.disposed = true;
    this.stop();

    if (this.ctx) {
      const target = this.ctx;
      this.ctx = null;
      this.audioUnlocked = false;
      try {
        void Promise.resolve(target.close()).catch(() => {});
      } catch {
        // Ignore close errors
      }
    }

    const disposableFallback = this.fallbackAdapter as {
      dispose?: () => void;
    };
    try {
      disposableFallback.dispose?.();
    } catch {
      // Ignore fallback dispose errors
    }
  }
}
