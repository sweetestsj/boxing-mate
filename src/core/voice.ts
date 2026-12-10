import { sanitizeCustomVoiceEndpoint } from './settings.js';
import type {
  CoachingCue,
  FetchLike,
  VoiceAdapter,
  VoicePersonaId,
  VoiceSpeakOptions,
} from './types.js';

export interface ElevenLabsVoiceSettings {
  readonly stability: number;
  readonly similarityBoost: number;
  readonly style: number;
  readonly useSpeakerBoost: boolean;
}

export interface VoicePersonaDefinition {
  readonly id: VoicePersonaId;
  readonly name: string;
  readonly description: string;
  readonly pitch: number;
  readonly rate: number;
  readonly preferredGender: 'male' | 'female' | 'neutral';
  readonly ttsInstructions: string;
  readonly elevenLabsSettings: ElevenLabsVoiceSettings;
}

export const VOICE_PERSONAS: Readonly<
  Record<VoicePersonaId, VoicePersonaDefinition>
> = Object.freeze({
  default_male: Object.freeze({
    id: 'default_male',
    name: 'Championship Hype',
    description:
      'Explosive, rhythmic fight-night swagger that keeps your hands flying.',
    pitch: 0.94,
    rate: 1.06,
    preferredGender: 'male',
    ttsInstructions:
      'Speak like a charismatic championship fight-night cornerman. Explosive, confident, rhythmic, punchy swagger. Deliver short clipped cues with electric energy and crisp emphasis.',
    elevenLabsSettings: Object.freeze({
      stability: 0.35,
      similarityBoost: 0.8,
      style: 0.65,
      useSpeakerBoost: true,
    }),
  }),
  default_female: Object.freeze({
    id: 'default_female',
    name: 'Iron Viper',
    description:
      'Sharp, fierce, high-tempo ringside coach demanding crisp speed.',
    pitch: 1.08,
    rate: 1.06,
    preferredGender: 'female',
    ttsInstructions:
      'Speak like a razor-sharp, fierce elite female boxing trainer. High tempo, commanding, crisp articulation, intense ringside focus with zero wasted words.',
    elevenLabsSettings: Object.freeze({
      stability: 0.4,
      similarityBoost: 0.8,
      style: 0.6,
      useSpeakerBoost: true,
    }),
  }),
  old_school_cornerman: Object.freeze({
    id: 'old_school_cornerman',
    name: 'Philly Cornerman',
    description:
      'Gritty, raspy, urgent classic gym trainer pushing chin protection and heart.',
    pitch: 0.84,
    rate: 1.08,
    preferredGender: 'male',
    ttsInstructions:
      'Speak like a gritty old-school Philadelphia gym cornerman between rounds. Raspy, street-smart, urgent warmth, calling the fighter kid with seasoned ringside authority.',
    elevenLabsSettings: Object.freeze({
      stability: 0.32,
      similarityBoost: 0.78,
      style: 0.7,
      useSpeakerBoost: true,
    }),
  }),
  calm_technician: Object.freeze({
    id: 'calm_technician',
    name: 'Ring Professor',
    description:
      'Surgical, composed, high-IQ tactical breakdown focused on angles and mechanics.',
    pitch: 0.96,
    rate: 0.95,
    preferredGender: 'neutral',
    ttsInstructions:
      'Speak like a surgical, world-class boxing tactician. Composed, measured, analytical, calm under fire, emphasizing mechanics, distance, and defensive geometry.',
    elevenLabsSettings: Object.freeze({
      stability: 0.68,
      similarityBoost: 0.82,
      style: 0.25,
      useSpeakerBoost: true,
    }),
  }),
  drill_sergeant: Object.freeze({
    id: 'drill_sergeant',
    name: 'No-Mercy Drill',
    description:
      'Intense, barked, relentless accountability with zero room for slack.',
    pitch: 0.8,
    rate: 1.12,
    preferredGender: 'male',
    ttsInstructions:
      'Speak like an intense, no-nonsense military boxing drill instructor. Barked cadence, relentless accountability, hard command presence, zero tolerance for dropped hands or lulls.',
    elevenLabsSettings: Object.freeze({
      stability: 0.28,
      similarityBoost: 0.75,
      style: 0.8,
      useSpeakerBoost: true,
    }),
  }),
  zen_counterpuncher: Object.freeze({
    id: 'zen_counterpuncher',
    name: 'Flow Counterpuncher',
    description:
      'Smooth, rhythmic, flow-state precision for relaxed speed and counter timing.',
    pitch: 0.94,
    rate: 0.98,
    preferredGender: 'neutral',
    ttsInstructions:
      'Speak with smooth, relaxed, rhythmic flow-state poise like a master counterpuncher. Cool cadence, effortless precision, breathing through exchanges and timing clean exits.',
    elevenLabsSettings: Object.freeze({
      stability: 0.58,
      similarityBoost: 0.82,
      style: 0.4,
      useSpeakerBoost: true,
    }),
  }),
  custom: Object.freeze({
    id: 'custom',
    name: 'Custom Voice',
    description:
      'Your own cloned or custom voice server configured in Advanced Audio.',
    pitch: 1.0,
    rate: 1.0,
    preferredGender: 'neutral',
    ttsInstructions:
      'Speak clearly as an athletic boxing coach with direct, motivating ringside delivery.',
    elevenLabsSettings: Object.freeze({
      stability: 0.45,
      similarityBoost: 0.8,
      style: 0.45,
      useSpeakerBoost: true,
    }),
  }),
});

export const VOICE_PERSONA_LIST: readonly VoicePersonaDefinition[] =
  Object.freeze([
    VOICE_PERSONAS.default_male,
    VOICE_PERSONAS.default_female,
    VOICE_PERSONAS.old_school_cornerman,
    VOICE_PERSONAS.calm_technician,
    VOICE_PERSONAS.drill_sergeant,
    VOICE_PERSONAS.zen_counterpuncher,
    VOICE_PERSONAS.custom,
  ]);

const PERSONA_TEMPLATES: Readonly<
  Record<VoicePersonaId, Readonly<Record<string, string>>>
> = Object.freeze({
  default_male: {
    warning_30s: '30 seconds! Championship rounds right here—step on the gas!',
    warning_10s: 'Final 10! Empty the tank—let those hands fly!',
    left_guard_drop: 'Lead hand high! Protect that chin, champ!',
    right_guard_drop: 'Right glove glued to the cheek—do not give away the hook!',
    guard_drop_punching:
      'Keep your free hand locked on your chin when you fire!',
    crossed_feet:
      'Do not cross your feet, champ! Keep that wide champion base!',
    flat_footed:
      'Bounce on the balls of your feet—stay light and explosive!',
    inactivity_lull: 'Too quiet! Touch them with the double jab and take over!',
    single_shots:
      'Stop throwing one at a time—let the 1-2-3 rip with swagger!',
    static_head: 'Snap and slip! Get your head off that center line!',
    post_combo_head:
      'Punch and roll out—do not stand in the pocket admiring it!',
    good_rhythm:
      'Lights-out rhythm and razor-sharp guard—keep cooking, champ!',
  },
  default_female: {
    warning_30s: 'Thirty seconds left—raise the tempo and hunt!',
    warning_10s: 'Ten seconds! Strike fast and finish lethal!',
    left_guard_drop: 'Snap your left straight back to your cheek—stay tight!',
    right_guard_drop: 'Lock that right glove to your jaw—zero openings!',
    guard_drop_punching:
      'Anchor your opposite hand to your cheek every time you strike!',
    crossed_feet: 'Keep your stance wide—never bring your ankles together!',
    flat_footed: 'Light on your toes! Cut angles and keep your feet moving!',
    inactivity_lull: 'Break the pause—whip the jab twice and step in!',
    single_shots:
      'Singles are too easy to read—chain your cross and hook behind it!',
    static_head: 'Slip off the line—make them miss!',
    post_combo_head:
      'Cut the angle right after your combo—never freeze in front!',
    good_rhythm: 'Deadly speed and airtight guard—keep slicing!',
  },
  old_school_cornerman: {
    warning_30s: 'Thirty seconds, kid! Put your foot on the gas!',
    warning_10s: 'Ten seconds! Bite down on the mouthpiece and let them go!',
    left_guard_drop: 'Get that left up, kid! Keep your chin tucked!',
    right_guard_drop: 'Right hand on the phone! Stop admire-watching!',
    guard_drop_punching:
      'Quit dropping your other hand when you punch—a hook will flatten you!',
    crossed_feet:
      'Watch your feet, kid! Step lead foot first—do not cross them!',
    flat_footed:
      'Quit standing in mud, kid! Stay up on your toes and bounce!',
    inactivity_lull: 'Quit waiting around—throw hands!',
    single_shots:
      'One punch at a time will not get it done, kid—put three together!',
    static_head: 'Move that head! You are standing right in front of it!',
    post_combo_head:
      'Punch and slip! Stop standing there like a heavy bag after you throw!',
    good_rhythm: 'Now you are cooking! Keep snapping that jab!',
  },
  calm_technician: {
    warning_30s: 'Thirty seconds remaining. Elevate cadence and own the pocket.',
    warning_10s: 'Ten seconds left. Crisp combinations, full guard return.',
    left_guard_drop: 'Left guard is drifting low. Reset to cheekbone height.',
    right_guard_drop: 'Right hand dropped below chin line. Seal the right side.',
    guard_drop_punching:
      'Non-punching guard is dropping during extensions. Seal your opposite cheek.',
    crossed_feet:
      'Base narrowed. Widen to shoulder width and preserve your stance.',
    flat_footed:
      'Feet are planted. Re-engage ankle bounce and lateral pivots.',
    inactivity_lull: 'Output paused. Re-establish range with a probing jab.',
    single_shots:
      'Single-shot pattern detected. Link two to three punches per entry.',
    static_head: 'Head is static on the center line. Add a slip on exit.',
    post_combo_head:
      'Static center-line exit after punching. Add a sharp slip on retraction.',
    good_rhythm: 'Composed pace, clean mechanics, and disciplined guard.',
  },
  drill_sergeant: {
    warning_30s: '30 seconds on the clock! Pick it up NOW—no coasting!',
    warning_10s: '10 seconds! All out! Give me everything you have left!',
    left_guard_drop: 'Hands UP! Get that left glove back on your chin NOW!',
    right_guard_drop: 'Right hand HIGH! Stop dropping your guard!',
    guard_drop_punching:
      'Lock that idle hand to your jaw! Do not telegraph!',
    crossed_feet: 'Do NOT cross your feet! Reset your base RIGHT NOW!',
    flat_footed: 'Wake those feet up! Up on your toes—MOVE!',
    inactivity_lull: 'Why did you stop?! Double jab—MOVE!',
    single_shots: 'One punch is lazy! Throw three-punch bursts—GO!',
    static_head: 'Head off the line! You are a sitting target!',
    post_combo_head: 'Punch and MOVE YOUR HEAD! Do not stand there!',
    good_rhythm: 'Outstanding output! Keep that guard locked and drive!',
  },
  zen_counterpuncher: {
    warning_30s: 'Thirty seconds. Breathe deep and pick up your flow.',
    warning_10s: 'Final ten. Stay loose, snap sharp, finish clean.',
    left_guard_drop: 'Float your left hand softly back to your cheek.',
    right_guard_drop: 'Keep your right glove resting home on your jaw.',
    guard_drop_punching:
      'Stay balanced—keep your rear hand home while the lead flows.',
    crossed_feet:
      'Stay grounded—keep your stance wide and balanced as you glide.',
    flat_footed:
      'Float on the balls of your feet—let every step flow smoothly.',
    inactivity_lull: 'Find your rhythm again—flick a relaxed probe jab.',
    single_shots: 'Let the hands flow in twos and threes—stay loose.',
    static_head: 'Slip off center like water—do not stay where you threw.',
    post_combo_head:
      'Exhale and glide off the line right after every exchange.',
    good_rhythm: 'Effortless flow, smooth exits, and clean guard.',
  },
  custom: {
    warning_30s: '30 seconds left! Pick up the pace!',
    warning_10s: '10 seconds! Finish strong!',
    left_guard_drop: 'Left hand up! Protect your chin.',
    right_guard_drop: 'Right hand up! Keep your guard tight.',
    guard_drop_punching:
      'Keep your opposite hand up to protect your chin while punching.',
    crossed_feet:
      'Do not cross your feet—keep a shoulder-width boxing stance!',
    flat_footed: 'Stay light on the balls of your feet and keep moving!',
    inactivity_lull: 'Keep working—snap your jab!',
    single_shots: 'Chain your punches—follow the jab with combinations!',
    static_head: 'Move your head off the center line!',
    post_combo_head: 'Slip off the center line immediately after every combo.',
    good_rhythm: 'Great pace and guard discipline—keep it up!',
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
