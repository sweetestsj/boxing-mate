import type {
  VoiceAdapter,
  VoicePersonaId,
  VoiceSpeakOptions,
} from '../core/types';
import { VOICE_PERSONAS } from '../core/voice';

export interface SpeechVoiceLike {
  readonly name: string;
  readonly lang: string;
  readonly default?: boolean;
}

export interface SpeechUtteranceLike {
  text: string;
  lang: string;
  pitch: number;
  rate: number;
  volume: number;
  voice: SpeechVoiceLike | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
}

export interface SpeechSynthesisLike {
  speak(utterance: SpeechUtteranceLike): void;
  cancel(): void;
  resume?(): void;
  getVoices?(): SpeechVoiceLike[];
}

export interface WebSpeechVoiceAdapterOptions {
  synthesis?: SpeechSynthesisLike | null;
  createUtterance?: ((text: string) => SpeechUtteranceLike) | null;
  maxSpeakWaitMs?: number;
}

const DEFAULT_SPEAK_TIMEOUT_MS = 30_000;

function defaultGetSynthesis(): SpeechSynthesisLike | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return null;
  }
  return (window.speechSynthesis as unknown as SpeechSynthesisLike) ?? null;
}

function defaultCreateUtterance(text: string): SpeechUtteranceLike | null {
  if (
    typeof window === 'undefined' ||
    typeof window.SpeechSynthesisUtterance !== 'function'
  ) {
    return null;
  }
  return new window.SpeechSynthesisUtterance(
    text,
  ) as unknown as SpeechUtteranceLike;
}

function selectVoiceForPersona(
  voices: SpeechVoiceLike[],
  persona: VoicePersonaId,
): SpeechVoiceLike | null {
  if (voices.length === 0) {
    return null;
  }

  const englishVoices = voices.filter((v) =>
    v.lang.toLowerCase().startsWith('en'),
  );
  const pool = englishVoices.length > 0 ? englishVoices : voices;
  const preferredGender = Object.prototype.hasOwnProperty.call(
    VOICE_PERSONAS,
    persona,
  )
    ? VOICE_PERSONAS[persona].preferredGender
    : 'neutral';

  if (preferredGender === 'female') {
    const match = pool.find((v) =>
      /female|samantha|victoria|karen|zira|aria|jenny|fiona|moira/i.test(
        v.name,
      ),
    );
    if (match) {
      return match;
    }
  } else if (preferredGender === 'male') {
    const match = pool.find((v) =>
      /male|daniel|alex|david|mark|guy|george|arthur|thomas/i.test(v.name),
    );
    if (match) {
      return match;
    }
  }

  return pool.find((v) => v.default) ?? pool[0];
}

/**
 * Browser Web Speech API implementation of `VoiceAdapter`.
 * Safely no-ops when `window.speechSynthesis` is unavailable.
 */
export class WebSpeechVoiceAdapter implements VoiceAdapter {
  readonly id = 'web-speech';

  private readonly synthesis: SpeechSynthesisLike | null;
  private readonly createUtterance: (text: string) => SpeechUtteranceLike | null;
  private readonly maxSpeakWaitMs: number;

  private unlocked = false;
  private speakGeneration = 0;
  private pendingResolve: (() => void) | null = null;

  constructor(options?: WebSpeechVoiceAdapterOptions) {
    this.synthesis =
      options?.synthesis !== undefined
        ? options.synthesis
        : defaultGetSynthesis();
    this.createUtterance =
      options?.createUtterance !== undefined
        ? (options.createUtterance ?? (() => null))
        : defaultCreateUtterance;
    this.maxSpeakWaitMs =
      typeof options?.maxSpeakWaitMs === 'number' &&
      Number.isFinite(options.maxSpeakWaitMs) &&
      options.maxSpeakWaitMs > 0
        ? options.maxSpeakWaitMs
        : DEFAULT_SPEAK_TIMEOUT_MS;
  }

  isSupported(): boolean {
    if (!this.synthesis) {
      return false;
    }
    if (typeof window === 'undefined') {
      return true;
    }
    return (
      typeof window.SpeechSynthesisUtterance === 'function' ||
      this.createUtterance !== defaultCreateUtterance
    );
  }

  /**
   * Synchronously unlocks Web Speech inside a user tap handler on mobile browsers.
   */
  unlock(): void {
    if (!this.synthesis || this.unlocked) {
      return;
    }
    try {
      this.synthesis.resume?.();
      const primer = this.createUtterance(' ');
      if (primer) {
        primer.volume = 0;
        primer.rate = 10;
        this.synthesis.speak(primer);
      }
      this.unlocked = true;
    } catch {
      // Safe fallback on restricted environments
    }
  }

  async speak(text: string, options?: VoiceSpeakOptions): Promise<void> {
    const trimmed = text.trim();
    if (trimmed === '' || !this.synthesis) {
      return;
    }

    if (options?.interrupt !== false) {
      this.stop();
    }

    const utterance = this.createUtterance(trimmed);
    if (!utterance) {
      return;
    }

    const personaId = options?.persona ?? 'default_male';
    const preset = Object.prototype.hasOwnProperty.call(
      VOICE_PERSONAS,
      personaId,
    )
      ? VOICE_PERSONAS[personaId]
      : VOICE_PERSONAS.default_male;

    utterance.lang = 'en-US';
    utterance.pitch = options?.pitch ?? preset.pitch;
    utterance.rate = options?.rate ?? preset.rate;
    utterance.volume = options?.volume ?? 1;

    try {
      const voices = this.synthesis.getVoices?.() ?? [];
      const selected = selectVoiceForPersona(voices, personaId);
      if (selected) {
        utterance.voice = selected;
      }
    } catch {
      // Ignore getVoices failure
    }

    const myGeneration = this.speakGeneration;

    await new Promise<void>((resolve) => {
      let settled = false;
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

      const finish = () => {
        if (settled) {
          return;
        }
        settled = true;
        if (timeoutHandle !== undefined) {
          clearTimeout(timeoutHandle);
        }
        if (this.pendingResolve === finish) {
          this.pendingResolve = null;
        }
        resolve();
      };

      this.pendingResolve = finish;
      utterance.onend = finish;
      utterance.onerror = finish;
      timeoutHandle = setTimeout(finish, this.maxSpeakWaitMs);

      try {
        if (myGeneration !== this.speakGeneration) {
          finish();
          return;
        }
        this.synthesis?.resume?.();
        this.synthesis?.speak(utterance);
      } catch {
        finish();
      }
    });
  }

  stop(): void {
    this.speakGeneration += 1;
    const resolvePending = this.pendingResolve;
    this.pendingResolve = null;
    if (resolvePending) {
      resolvePending();
    }
    if (this.synthesis) {
      try {
        this.synthesis.cancel();
      } catch {
        // Ignore cancel failure
      }
    }
  }

  dispose(): void {
    this.stop();
  }
}
