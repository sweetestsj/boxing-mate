import {
  VOICE_BACKENDS,
  VOICE_PERSONA_IDS,
  isValidVoiceProfileId,
  normalizeRoundDurationSeconds,
  type RoundDurationSeconds,
  type VoiceBackend,
  type VoicePersonaId,
} from './types.js';

export const SETTINGS_VERSION = 1 as const;
export const SETTINGS_STORAGE_KEY = 'boxing-mate:settings';
export const PIN_STORAGE_KEY = 'boxing-mate:pin';
export const MAX_CUSTOM_VOICE_ENDPOINT_LENGTH = 2048;

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const WHITESPACE_RE = /\s/;
const HTTP_HTTPS_PREFIX_RE = /^https?:\/\//i;
const RELATIVE_BASE_ORIGIN = 'https://boxing-mate.local';

export interface UserSettings {
  version: typeof SETTINGS_VERSION;
  roundDurationSeconds: RoundDurationSeconds;
  voicePersona: VoicePersonaId;
  voiceBackend: VoiceBackend;
  customVoiceEndpoint: string;
  customVoiceProfileId: string | null;
  showPoseOverlay: boolean;
  recordRound: boolean;
  demoMode: boolean;
  voiceEnabled: boolean;
}

export const DEFAULT_SETTINGS: Readonly<UserSettings> = Object.freeze({
  version: SETTINGS_VERSION,
  roundDurationSeconds: 180,
  voicePersona: 'default_male',
  voiceBackend: 'auto',
  customVoiceEndpoint: '',
  customVoiceProfileId: null,
  showPoseOverlay: true,
  recordRound: false,
  demoMode: false,
  voiceEnabled: true,
});

/**
 * Minimal storage contract so settings helpers remain decoupled from DOM `window`.
 */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function safeGetOwn(record: Record<string, unknown>, key: string): unknown {
  try {
    if (!Object.prototype.hasOwnProperty.call(record, key)) {
      return undefined;
    }
    return record[key];
  } catch {
    return undefined;
  }
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isValidVoicePersona(value: unknown): value is VoicePersonaId {
  return (
    typeof value === 'string' &&
    (VOICE_PERSONA_IDS as readonly string[]).includes(value)
  );
}

function resolveVoiceBackend(value: unknown): VoiceBackend {
  return typeof value === 'string' &&
    (VOICE_BACKENDS as readonly string[]).includes(value)
    ? (value as VoiceBackend)
    : DEFAULT_SETTINGS.voiceBackend;
}

export function sanitizeCustomVoiceEndpoint(value: unknown): string {
  if (typeof value !== 'string') {
    return DEFAULT_SETTINGS.customVoiceEndpoint;
  }
  if (CONTROL_CHAR_RE.test(value)) {
    return '';
  }
  const trimmed = value.trim();
  if (
    trimmed === '' ||
    trimmed.length > MAX_CUSTOM_VOICE_ENDPOINT_LENGTH ||
    WHITESPACE_RE.test(trimmed) ||
    trimmed.includes('\\')
  ) {
    return '';
  }

  try {
    if (trimmed.startsWith('/')) {
      if (trimmed.startsWith('//')) {
        return '';
      }
      const parsed = new URL(trimmed, RELATIVE_BASE_ORIGIN);
      if (
        parsed.origin !== RELATIVE_BASE_ORIGIN ||
        parsed.username !== '' ||
        parsed.password !== '' ||
        !parsed.pathname.startsWith('/') ||
        parsed.pathname.startsWith('//')
      ) {
        return '';
      }
      const normalized = `${parsed.pathname}${parsed.search}${parsed.hash}`;
      return normalized.length <= MAX_CUSTOM_VOICE_ENDPOINT_LENGTH
        ? normalized
        : '';
    }

    if (!HTTP_HTTPS_PREFIX_RE.test(trimmed)) {
      return '';
    }

    const parsed = new URL(trimmed);
    if (
      (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
      parsed.username !== '' ||
      parsed.password !== '' ||
      parsed.hostname === ''
    ) {
      return '';
    }
    return parsed.href.length <= MAX_CUSTOM_VOICE_ENDPOINT_LENGTH
      ? parsed.href
      : '';
  } catch {
    return '';
  }
}

function sanitizeBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function resolveRoundDuration(record: Record<string, unknown>): RoundDurationSeconds {
  const rawDuration = safeGetOwn(record, 'roundDurationSeconds');
  if (isFiniteNumber(rawDuration)) {
    return normalizeRoundDurationSeconds(
      rawDuration,
      DEFAULT_SETTINGS.roundDurationSeconds,
    );
  }

  const rawVersion = safeGetOwn(record, 'version');
  const isLegacyCandidate =
    rawVersion === undefined || rawVersion === 0 || rawDuration === undefined;

  if (isLegacyCandidate) {
    const legacyMinutes = safeGetOwn(record, 'durationMinutes');
    if (
      typeof legacyMinutes === 'number' &&
      Number.isFinite(legacyMinutes) &&
      (legacyMinutes === 1 || legacyMinutes === 2 || legacyMinutes === 3)
    ) {
      return legacyMinutes * 60;
    }
  }

  return DEFAULT_SETTINGS.roundDurationSeconds;
}

function resolveVoicePersona(record: Record<string, unknown>): VoicePersonaId {
  const rawPersona = safeGetOwn(record, 'voicePersona');
  if (isValidVoicePersona(rawPersona)) {
    return rawPersona;
  }

  const rawVersion = safeGetOwn(record, 'version');
  const isLegacyCandidate =
    rawVersion === undefined || rawVersion === 0 || rawPersona === undefined;

  if (isLegacyCandidate) {
    const legacyPersona = safeGetOwn(record, 'persona');
    if (isValidVoicePersona(legacyPersona)) {
      return legacyPersona;
    }
  }

  return DEFAULT_SETTINGS.voicePersona;
}

function cloneDefaults(): UserSettings {
  return { ...DEFAULT_SETTINGS };
}

/**
 * Pure, exception-safe migration and validation for persisted or untrusted settings.
 * Safely handles null/undefined, invalid types, corrupt fields, legacy v0 shapes,
 * and prototype-pollution payloads without ever throwing or mutating prototypes.
 */
export function migrateSettings(raw: unknown): UserSettings {
  try {
    if (!isPlainRecord(raw)) {
      return cloneDefaults();
    }

    return {
      version: SETTINGS_VERSION,
      roundDurationSeconds: resolveRoundDuration(raw),
      voicePersona: resolveVoicePersona(raw),
      voiceBackend: resolveVoiceBackend(safeGetOwn(raw, 'voiceBackend')),
      customVoiceEndpoint: sanitizeCustomVoiceEndpoint(
        safeGetOwn(raw, 'customVoiceEndpoint'),
      ),
      customVoiceProfileId: (() => {
        const rawProfileId = safeGetOwn(raw, 'customVoiceProfileId');
        return isValidVoiceProfileId(rawProfileId) ? rawProfileId : null;
      })(),
      showPoseOverlay: sanitizeBoolean(
        safeGetOwn(raw, 'showPoseOverlay'),
        DEFAULT_SETTINGS.showPoseOverlay,
      ),
      recordRound: sanitizeBoolean(
        safeGetOwn(raw, 'recordRound'),
        DEFAULT_SETTINGS.recordRound,
      ),
      demoMode: sanitizeBoolean(
        safeGetOwn(raw, 'demoMode'),
        DEFAULT_SETTINGS.demoMode,
      ),
      voiceEnabled: sanitizeBoolean(
        safeGetOwn(raw, 'voiceEnabled'),
        DEFAULT_SETTINGS.voiceEnabled,
      ),
    };
  } catch {
    return cloneDefaults();
  }
}

function getDefaultStorage(): StorageLike | undefined {
  try {
    const candidate = (globalThis as { localStorage?: unknown }).localStorage;
    if (
      typeof candidate === 'object' &&
      candidate !== null &&
      typeof (candidate as StorageLike).getItem === 'function' &&
      typeof (candidate as StorageLike).setItem === 'function'
    ) {
      return candidate as StorageLike;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * Loads and migrates user settings from the provided storage (or global localStorage).
 * Always returns a valid UserSettings object and never throws.
 */
export function loadSettings(storage?: StorageLike): UserSettings {
  const target = storage ?? getDefaultStorage();
  if (!target) {
    return cloneDefaults();
  }

  try {
    const serialized = target.getItem(SETTINGS_STORAGE_KEY);
    if (serialized === null || serialized === '') {
      return cloneDefaults();
    }
    const parsed: unknown = JSON.parse(serialized);
    return migrateSettings(parsed);
  } catch {
    return cloneDefaults();
  }
}

/**
 * Sanitizes and persists user settings to the provided storage (or global localStorage).
 * Returns true if persistence succeeded, false otherwise. Never throws.
 */
export function saveSettings(
  settings: UserSettings,
  storage?: StorageLike,
): boolean {
  const target = storage ?? getDefaultStorage();
  if (!target) {
    return false;
  }

  try {
    const sanitized = migrateSettings(settings);
    target.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(sanitized));
    return true;
  } catch {
    return false;
  }
}
