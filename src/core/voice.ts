import { sanitizeCustomVoiceEndpoint } from './settings.js';
import type {
  CoachingCue,
  FetchLike,
  VoiceAdapter,
  VoicePersonaId,
  VoiceSpeakOptions,
} from './types.js';

export interface VoicePersonaDefinition {
  readonly id: VoicePersonaId;
  readonly name: string;
  readonly description: string;
  readonly pitch: number;
  readonly rate: number;
  readonly preferredGender: 'male' | 'female' | 'neutral';
}

export const VOICE_PERSONAS: Readonly<
  Record<VoicePersonaId, VoicePersonaDefinition>
> = Object.freeze({
  default_male: Object.freeze({
    id: 'default_male',
    name: 'Default Male',
    description: 'Clear, steady boxing coach voice with direct cues.',
    pitch: 0.95,
    rate: 1.02,
    preferredGender: 'male',
  }),
  default_female: Object.freeze({
    id: 'default_female',
    name: 'Default Female',
    description: 'Crisp, articulate coach voice focused on clean tempo.',
    pitch: 1.08,
    rate: 1.04,
    preferredGender: 'female',
  }),
  old_school_cornerman: Object.freeze({
    id: 'old_school_cornerman',
    name: 'Old-School Cornerman',
    description: 'Gritty gym-corner urgency that pushes volume and chin protection.',
    pitch: 0.85,
    rate: 1.08,
    preferredGender: 'male',
  }),
  calm_technician: Object.freeze({
    id: 'calm_technician',
    name: 'Calm Technician',
    description: 'Composed tactical cues emphasizing mechanics and defense.',
    pitch: 0.98,
    rate: 0.94,
    preferredGender: 'neutral',
  }),
  custom: Object.freeze({
    id: 'custom',
    name: 'Custom Voice',
    description: 'Routes coaching cues through a configured HTTP TTS endpoint.',
    pitch: 1.0,
    rate: 1.0,
    preferredGender: 'neutral',
  }),
});

export const VOICE_PERSONA_LIST: readonly VoicePersonaDefinition[] =
  Object.freeze([
    VOICE_PERSONAS.default_male,
    VOICE_PERSONAS.default_female,
    VOICE_PERSONAS.old_school_cornerman,
    VOICE_PERSONAS.calm_technician,
    VOICE_PERSONAS.custom,
  ]);

const PERSONA_TEMPLATES: Readonly<
  Record<VoicePersonaId, Readonly<Record<string, string>>>
> = Object.freeze({
  default_male: {
    warning_30s: '30 seconds left! Pick up the pace!',
    warning_10s: '10 seconds! Empty the tank!',
    left_guard_drop: 'Left hand up! Protect your chin.',
    right_guard_drop: 'Right hand up! Keep that guard tight.',
    guard_drop_punching: 'Keep your non-punching hand glued to your chin when you throw!',
    inactivity_lull: 'Stay busy! Snap the jab out.',
    single_shots: 'Stop throwing single shots — chain your jab into a 1-2-3!',
    static_head: 'Move your head off the center line!',
    post_combo_head: 'Move your head right after punching — do not admire your work!',
    good_rhythm: 'Great pace and tight guard — keep working!',
  },
  default_female: {
    warning_30s: 'Thirty seconds remaining — lift your work rate!',
    warning_10s: 'Final ten seconds — finish sharp!',
    left_guard_drop: 'Watch your left hand — bring it straight back to the chin.',
    right_guard_drop: 'Keep your right hand glued to your cheek.',
    guard_drop_punching: 'Anchor your opposite hand to your cheek while you punch.',
    inactivity_lull: 'Reset your rhythm — double up that jab.',
    single_shots: 'Chain your combinations — follow that jab with the cross and hook.',
    static_head: 'Slip after you punch — do not stay on the line.',
    post_combo_head: 'Slip or roll off the line immediately after every combination.',
    good_rhythm: 'Sharp combinations and clean guard recovery!',
  },
  old_school_cornerman: {
    warning_30s: 'Thirty seconds, kid! Put your foot on the gas!',
    warning_10s: 'Ten seconds! Bite down and let your hands go!',
    left_guard_drop: 'Get that left up, kid! Keep your chin tucked!',
    right_guard_drop: 'Right hand on the phone! Stop admire-watching!',
    guard_drop_punching: 'Quit dropping your other hand when you punch — a hook will flatten you!',
    inactivity_lull: 'Quit waiting around — throw hands!',
    single_shots: 'One punch at a time will not get it done, kid — put three together!',
    static_head: 'Move that head! You are standing right in front of it!',
    post_combo_head: 'Punch and slip! Stop standing there like a heavy bag after you throw!',
    good_rhythm: 'Now you are cooking! Keep snapping that jab!',
  },
  calm_technician: {
    warning_30s: 'Thirty seconds left. Maintain cadence and clean exits.',
    warning_10s: 'Ten seconds remaining. Crisp combinations, full guard return.',
    left_guard_drop: 'Left guard is drifting low. Reset to cheekbone height.',
    right_guard_drop: 'Right hand dropped below chin line. Seal the right side.',
    guard_drop_punching: 'Non-punching guard is dropping during extensions. Seal your opposite cheek.',
    inactivity_lull: 'Output paused. Re-establish range with a probing jab.',
    single_shots: 'Single-shot pattern detected. Link two to three punches per entry.',
    static_head: 'Head is static on the center line. Add a slip on exit.',
    post_combo_head: 'Static center-line exit after punching. Add a sharp slip on retraction.',
    good_rhythm: 'Composed pace and disciplined guard positioning.',
  },
  custom: {
    warning_30s: '30 seconds left! Pick up the pace!',
    warning_10s: '10 seconds! Finish strong!',
    left_guard_drop: 'Left hand up! Protect your chin.',
    right_guard_drop: 'Right hand up! Keep your guard tight.',
    guard_drop_punching: 'Keep your opposite hand up to protect your chin while punching.',
    inactivity_lull: 'Keep working — snap your jab!',
    single_shots: 'Chain your punches — follow the jab with combinations!',
    static_head: 'Move your head off the center line!',
    post_combo_head: 'Slip off the center line immediately after every combo.',
    good_rhythm: 'Great pace and guard discipline — keep it up!',
  },
});

/**
 * Formats a coaching cue into persona-tailored spoken text.
 * Falls back cleanly to `cue.text` if no specific template matches `issueKey`.
 */
export function formatCueForPersona(
  cue: CoachingCue,
  persona: VoicePersonaId,
): string {
  const templates = Object.prototype.hasOwnProperty.call(
    PERSONA_TEMPLATES,
    persona,
  )
    ? PERSONA_TEMPLATES[persona]
    : PERSONA_TEMPLATES.default_male;
  if (
    cue.issueKey &&
    Object.prototype.hasOwnProperty.call(templates, cue.issueKey)
  ) {
    return templates[cue.issueKey];
  }
  return cue.text;
}

/**
 * Silent `VoiceAdapter` used when voice is muted or in headless environments.
 */
export class NoopVoiceAdapter implements VoiceAdapter {
  readonly id = 'noop';

  isSupported(): boolean {
    return true;
  }

  unlock(): void {
    // No-op
  }

  async speak(_text: string, _options?: VoiceSpeakOptions): Promise<void> {
    // Silent no-op
  }

  stop(): void {
    // No-op
  }
}

export interface HttpTtsVoiceAdapterOptions {
  endpoint?: string;
  apiKey?: string;
  fetch?: FetchLike;
  timeoutMs?: number;
  onAudioPayload?: (
    audio: ArrayBuffer,
    contentType: string,
  ) => Promise<void> | void;
}

const DEFAULT_TTS_TIMEOUT_MS = 5000;

/**
 * Pluggable HTTP TTS `VoiceAdapter` ready for ElevenLabs, OpenAI TTS, or a custom TTS proxy.
 * Accepts an injectable `fetch` implementation so core stays 100% DOM-free.
 */
export class HttpTtsVoiceAdapter implements VoiceAdapter {
  readonly id = 'http-tts';
  private readonly endpoint: string;
  private readonly apiKey?: string;
  private readonly fetchFn?: FetchLike;
  private readonly timeoutMs: number;
  private readonly onAudioPayload?: (
    audio: ArrayBuffer,
    contentType: string,
  ) => Promise<void> | void;

  private activeControllers = new Set<AbortController>();
  private stopGeneration = 0;

  constructor(options?: HttpTtsVoiceAdapterOptions) {
    this.endpoint = sanitizeCustomVoiceEndpoint(options?.endpoint ?? '');
    this.apiKey = options?.apiKey;
    this.fetchFn =
      options?.fetch ??
      (typeof globalThis.fetch === 'function'
        ? (globalThis.fetch.bind(globalThis) as FetchLike)
        : undefined);
    this.timeoutMs =
      typeof options?.timeoutMs === 'number' &&
      Number.isFinite(options.timeoutMs) &&
      options.timeoutMs > 0
        ? options.timeoutMs
        : DEFAULT_TTS_TIMEOUT_MS;
    this.onAudioPayload = options?.onAudioPayload;
  }

  isSupported(): boolean {
    return Boolean(this.fetchFn) && this.endpoint !== '';
  }

  unlock(): void {
    // HTTP TTS does not require browser Web Speech gesture unlocking.
  }

  async speak(text: string, options?: VoiceSpeakOptions): Promise<void> {
    const trimmedText = text.trim();
    if (trimmedText === '') {
      return;
    }

    const hasOverride =
      typeof options?.customEndpoint === 'string' &&
      options.customEndpoint.trim() !== '';
    const targetEndpoint = hasOverride
      ? sanitizeCustomVoiceEndpoint(options?.customEndpoint)
      : this.endpoint;

    if (!this.fetchFn) {
      throw new Error('HTTP TTS fetch implementation is not available.');
    }
    if (targetEndpoint === '') {
      throw new Error('HTTP TTS endpoint is missing or invalid.');
    }

    if (options?.interrupt !== false) {
      this.stop();
    }

    const myGeneration = this.stopGeneration;
    const personaId = options?.persona ?? 'custom';
    const preset = Object.prototype.hasOwnProperty.call(
      VOICE_PERSONAS,
      personaId,
    )
      ? VOICE_PERSONAS[personaId]
      : VOICE_PERSONAS.custom;

    const controller =
      typeof AbortController !== 'undefined' ? new AbortController() : null;
    if (controller) {
      this.activeControllers.add(controller);
    }

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;

    const cancellationPromise = new Promise<never>((_resolve, reject) => {
      timeoutHandle = setTimeout(() => {
        reject(new Error(`HTTP TTS request timed out after ${this.timeoutMs}ms`));
        controller?.abort();
      }, this.timeoutMs);

      if (controller) {
        onAbort = () => {
          reject(new Error('HTTP TTS request aborted'));
        };
        controller.signal.addEventListener('abort', onAbort, { once: true });
      }
    });

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (this.apiKey) {
        headers.Authorization = `Bearer ${this.apiKey}`;
      }

      const response = await Promise.race([
        this.fetchFn(targetEndpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            text: trimmedText,
            persona: personaId,
            rate: options?.rate ?? preset.rate,
            pitch: options?.pitch ?? preset.pitch,
            volume: options?.volume ?? 1,
          }),
          signal: controller?.signal,
        }),
        cancellationPromise,
      ]);

      if (controller?.signal.aborted || myGeneration !== this.stopGeneration) {
        throw new Error('HTTP TTS request aborted');
      }

      if (!response.ok) {
        throw new Error(`HTTP TTS request failed with status ${response.status}`);
      }

      if (this.onAudioPayload && typeof response.arrayBuffer === 'function') {
        const audio = await Promise.race([
          response.arrayBuffer(),
          cancellationPromise,
        ]);
        if (controller?.signal.aborted || myGeneration !== this.stopGeneration) {
          throw new Error('HTTP TTS request aborted');
        }
        await this.onAudioPayload(audio, 'audio/mpeg');
      }
    } finally {
      if (timeoutHandle !== undefined) {
        clearTimeout(timeoutHandle);
      }
      if (controller) {
        if (onAbort) {
          controller.signal.removeEventListener('abort', onAbort);
        }
        this.activeControllers.delete(controller);
      }
    }
  }

  stop(): void {
    this.stopGeneration += 1;
    const controllers = Array.from(this.activeControllers);
    this.activeControllers.clear();
    for (const controller of controllers) {
      controller.abort();
    }
  }
}
