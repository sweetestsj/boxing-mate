export interface AudioGainParamLike {
  value: number;
  setValueAtTime(value: number, startTime: number): void;
  exponentialRampToValueAtTime(value: number, endTime: number): void;
}

export interface AudioFreqParamLike {
  value: number;
  setValueAtTime(value: number, startTime: number): void;
}

export interface AudioGainNodeLike {
  gain: AudioGainParamLike;
  connect(destination: unknown): void;
}

export interface AudioOscillatorNodeLike {
  type: OscillatorType;
  frequency: AudioFreqParamLike;
  connect(destination: unknown): void;
  start(when?: number): void;
  stop(when?: number): void;
}

export interface AudioBufferSourceNodeLike {
  buffer: unknown;
  connect(destination: unknown): void;
  start(when?: number): void;
}

export interface AudioContextLike {
  readonly currentTime: number;
  readonly sampleRate: number;
  readonly state: AudioContextState | string;
  readonly destination: unknown;
  resume(): Promise<void> | void;
  close(): Promise<void> | void;
  createOscillator(): AudioOscillatorNodeLike;
  createGain(): AudioGainNodeLike;
  createBuffer(
    numberOfChannels: number,
    length: number,
    sampleRate: number,
  ): unknown;
  createBufferSource(): AudioBufferSourceNodeLike;
}

export interface WebAudioBellOptions {
  createAudioContext?: () => AudioContextLike | null;
}

function defaultCreateAudioContext(): AudioContextLike | null {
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
    return new ctor() as unknown as AudioContextLike;
  } catch {
    return null;
  }
}

/**
 * Synthesized Web Audio API boxing bell, countdown tone, and 10-second clapper.
 * Gracefully degrades to safe no-ops when Web Audio is unavailable.
 */
export class WebAudioBell {
  private readonly createContext: () => AudioContextLike | null;
  private ctx: AudioContextLike | null = null;
  private unlocked = false;
  private disposed = false;

  constructor(options?: WebAudioBellOptions) {
    this.createContext =
      options?.createAudioContext ?? defaultCreateAudioContext;
  }

  isSupported(): boolean {
    if (this.disposed) {
      return false;
    }
    if (this.ctx !== null) {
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

  private ensureContext(): AudioContextLike | null {
    if (this.disposed) {
      return null;
    }
    if (this.ctx === null) {
      this.ctx = this.createContext();
    }
    return this.ctx;
  }

  /**
   * Synchronously unlocks audio playback on user gesture (required by iOS/Bluetooth).
   */
  unlock(): void {
    const ctx = this.ensureContext();
    if (!ctx) {
      return;
    }
    try {
      if (ctx.state === 'suspended') {
        void Promise.resolve(ctx.resume()).catch(() => {});
      }
      if (!this.unlocked) {
        const buffer = ctx.createBuffer(1, 1, ctx.sampleRate || 22050);
        const source = ctx.createBufferSource();
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.0001, ctx.currentTime);
        source.buffer = buffer;
        source.connect(gain);
        gain.connect(ctx.destination);
        source.start(ctx.currentTime);
        this.unlocked = true;
      }
    } catch {
      // Ignore Web Audio autoplay restrictions gracefully
    }
  }

  playCountdownBeep(step: 3 | 2 | 1): void {
    const ctx = this.ensureContext();
    if (!ctx) {
      return;
    }
    const freq = step === 1 ? 880 : 660;
    this.playTone(ctx, ctx.currentTime, freq, 0.12, 0.22, 'sine');
  }

  ringRoundStart(): void {
    const ctx = this.ensureContext();
    if (!ctx) {
      return;
    }
    this.strikeBell(ctx, ctx.currentTime, 1.05);
  }

  playTenSecondClapper(): void {
    const ctx = this.ensureContext();
    if (!ctx) {
      return;
    }
    const base = ctx.currentTime;
    this.playWoodClap(ctx, base);
    this.playWoodClap(ctx, base + 0.13);
    this.playWoodClap(ctx, base + 0.26);
  }

  ringRoundEnd(): void {
    const ctx = this.ensureContext();
    if (!ctx) {
      return;
    }
    const base = ctx.currentTime;
    this.strikeBell(ctx, base, 0.45);
    this.strikeBell(ctx, base + 0.22, 0.45);
    this.strikeBell(ctx, base + 0.44, 1.1);
  }

  dispose(): void {
    this.disposed = true;
    if (this.ctx) {
      const target = this.ctx;
      this.ctx = null;
      this.unlocked = false;
      try {
        void Promise.resolve(target.close()).catch(() => {});
      } catch {
        // Ignore close errors on already-closed contexts
      }
    }
  }

  private strikeBell(
    ctx: AudioContextLike,
    startTime: number,
    durationSec: number,
  ): void {
    const partials: Array<[number, number, OscillatorType]> = [
      [784, 0.28, 'sine'],
      [1188, 0.16, 'triangle'],
      [1580, 0.12, 'sine'],
      [2376, 0.07, 'sine'],
    ];
    for (const [freq, peakGain, type] of partials) {
      this.playTone(ctx, startTime, freq, durationSec, peakGain, type);
    }
  }

  private playWoodClap(ctx: AudioContextLike, startTime: number): void {
    this.playTone(ctx, startTime, 980, 0.045, 0.26, 'square');
    this.playTone(ctx, startTime, 1520, 0.035, 0.16, 'triangle');
  }

  private playTone(
    ctx: AudioContextLike,
    startTime: number,
    freq: number,
    durationSec: number,
    peakGain: number,
    type: OscillatorType,
  ): void {
    try {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, startTime);

      gain.gain.setValueAtTime(peakGain, startTime);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + durationSec);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(startTime);
      osc.stop(startTime + durationSec + 0.01);
    } catch {
      // Safe no-op on broken audio nodes
    }
  }
}
