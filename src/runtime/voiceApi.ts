import { normalizeBaseUrl, resolveAppPath } from '../core/apiPath';
import { PIN_STORAGE_KEY } from '../core/settings';
import {
  isValidVoiceProfileId,
  type VoiceProfileSummary,
} from '../core/types';
import { getPrimaryPersonaCuePhrases } from '../core/voice';

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;

export const BOXING_VOICE_SCRIPT =
  'Hands up! Protect that chin, champ! Snap the double jab, follow with the straight right, and slip off the center line! Thirty seconds left—bite down, stay light on your toes, and let those combinations fly right through the bell!';

export function getPrewarmTargetCount(): number {
  return getPrimaryPersonaCuePhrases('custom').length;
}

export function getAdminPath(baseUrl: string = import.meta.env?.BASE_URL ?? '/boxingmate/'): string {
  return resolveAppPath('admin', baseUrl);
}

export function getCoachPath(baseUrl: string = import.meta.env?.BASE_URL ?? '/boxingmate/'): string {
  return normalizeBaseUrl(baseUrl);
}

export function isAdminPathname(pathname: string): boolean {
  const clean = pathname.replace(/\/+$/, '');
  return clean === '/admin' || clean.endsWith('/admin');
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function normalizeVoiceProfile(raw: unknown): VoiceProfileSummary | null {
  if (!isPlainRecord(raw)) {
    return null;
  }
  const id = raw.id;
  const name = raw.name;
  const createdAt = raw.createdAt;
  const prewarmedCount = raw.prewarmedCount;
  const mimeRaw =
    typeof raw.sampleMimeType === 'string'
      ? raw.sampleMimeType
      : typeof raw.mimeType === 'string'
        ? raw.mimeType
        : null;
  const sizeRaw =
    typeof raw.sampleSizeBytes === 'number'
      ? raw.sampleSizeBytes
      : typeof raw.sizeBytes === 'number'
        ? raw.sizeBytes
        : null;
  const durationRaw =
    raw.sampleDurationSeconds !== undefined
      ? raw.sampleDurationSeconds
      : raw.durationSeconds;

  if (
    !isValidVoiceProfileId(id) ||
    typeof name !== 'string' ||
    name.trim() === '' ||
    CONTROL_CHAR_RE.test(name) ||
    typeof createdAt !== 'string' ||
    CONTROL_CHAR_RE.test(createdAt) ||
    mimeRaw === null ||
    CONTROL_CHAR_RE.test(mimeRaw) ||
    sizeRaw === null ||
    !Number.isFinite(sizeRaw) ||
    sizeRaw < 0 ||
    typeof prewarmedCount !== 'number' ||
    !Number.isFinite(prewarmedCount) ||
    prewarmedCount < 0
  ) {
    return null;
  }

  const profile: VoiceProfileSummary = {
    id,
    name: name.trim(),
    createdAt,
    sampleMimeType: mimeRaw.trim(),
    sampleSizeBytes: Math.round(sizeRaw),
    prewarmedCount: Math.round(prewarmedCount),
  };

  if (typeof durationRaw === 'number' && Number.isFinite(durationRaw) && durationRaw > 0) {
    profile.sampleDurationSeconds = durationRaw;
  }

  return profile;
}

export function loadStoredPin(): string | null {
  try {
    const raw = globalThis.localStorage?.getItem(PIN_STORAGE_KEY);
    if (typeof raw !== 'string' || CONTROL_CHAR_RE.test(raw)) {
      return null;
    }
    const trimmed = raw.trim();
    return trimmed === '' ? null : trimmed;
  } catch {
    return null;
  }
}

export function saveStoredPin(pin: string): void {
  try {
    const trimmed = pin.trim();
    if (trimmed === '' || CONTROL_CHAR_RE.test(trimmed)) {
      globalThis.localStorage?.removeItem(PIN_STORAGE_KEY);
      return;
    }
    globalThis.localStorage?.setItem(PIN_STORAGE_KEY, trimmed);
  } catch {
    // Ignore storage errors
  }
}

export function clearStoredPin(): void {
  try {
    globalThis.localStorage?.removeItem(PIN_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function buildPinHeaders(
  pin: string | null | undefined,
  extra?: Record<string, string>,
): Record<string, string> {
  const headers: Record<string, string> = { ...(extra ?? {}) };
  if (typeof pin === 'string' && !CONTROL_CHAR_RE.test(pin) && pin.trim() !== '') {
    headers['X-Boxing-Mate-Pin'] = pin.trim();
  }
  return headers;
}

async function readErrorMessage(
  response: Response,
  fallback: string,
): Promise<string> {
  try {
    const payload = (await response.json()) as unknown;
    if (isPlainRecord(payload) && typeof payload.error === 'string' && payload.error.trim() !== '') {
      return payload.error.trim();
    }
  } catch {
    // Ignore non-JSON error body
  }
  return fallback;
}

export async function verifyAccessPin(
  pin: string,
  baseUrl: string = import.meta.env?.BASE_URL ?? '/boxingmate/',
): Promise<{
  ok: boolean;
  status: number;
  error?: string;
  retryAfterSeconds?: number;
}> {
  const trimmed = pin.trim();
  try {
    const response = await globalThis.fetch(resolveAppPath('api/auth/verify', baseUrl), {
      method: 'POST',
      headers: buildPinHeaders(trimmed, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ pin: trimmed }),
    });
    if (response.ok) {
      return { ok: true, status: response.status };
    }
    const retryAfterRaw = response.headers?.get?.('retry-after');
    const retryAfterSeconds =
      retryAfterRaw && Number.isFinite(Number(retryAfterRaw))
        ? Math.max(1, Math.round(Number(retryAfterRaw)))
        : undefined;
    const error = await readErrorMessage(
      response,
      response.status === 429
        ? 'Too many attempts. Please wait and try again.'
        : 'Invalid PIN.',
    );
    return { ok: false, status: response.status, error, retryAfterSeconds };
  } catch {
    return { ok: false, status: 0, error: 'Unable to reach server to verify PIN.' };
  }
}

export async function fetchVoiceProfiles(
  pin: string | null,
  baseUrl: string = import.meta.env?.BASE_URL ?? '/boxingmate/',
  signal?: AbortSignal,
): Promise<
  | { ok: true; voices: VoiceProfileSummary[] }
  | { ok: false; status: number; error: string }
> {
  try {
    const response = await globalThis.fetch(resolveAppPath('api/voices', baseUrl), {
      method: 'GET',
      headers: buildPinHeaders(pin),
      signal,
    });
    if (!response.ok) {
      const error = await readErrorMessage(
        response,
        response.status === 401
          ? 'PIN required to load voice profiles.'
          : 'Unable to load voice profiles.',
      );
      return { ok: false, status: response.status, error };
    }
    const payload = (await response.json()) as unknown;
    const rawList =
      isPlainRecord(payload) && Array.isArray(payload.voices)
        ? payload.voices
        : [];
    const voices: VoiceProfileSummary[] = [];
    for (const item of rawList) {
      const normalized = normalizeVoiceProfile(item);
      if (normalized) {
        voices.push(normalized);
      }
    }
    return { ok: true, voices };
  } catch {
    return { ok: false, status: 0, error: 'Unable to load voice profiles.' };
  }
}

export interface CreateVoiceProfileRequest {
  name: string;
  consent: true;
  mimeType: string;
  audioBase64: string;
  durationSeconds?: number;
}

export async function createVoiceProfile(
  input: CreateVoiceProfileRequest,
  pin: string | null,
  baseUrl: string = import.meta.env?.BASE_URL ?? '/boxingmate/',
): Promise<
  | { ok: true; voice: VoiceProfileSummary }
  | { ok: false; status: number; error: string }
> {
  const body: Record<string, unknown> = {
    name: input.name.trim(),
    consent: true,
    mimeType: input.mimeType,
    audioBase64: input.audioBase64,
  };
  if (
    typeof input.durationSeconds === 'number' &&
    Number.isFinite(input.durationSeconds) &&
    input.durationSeconds >= 1 &&
    input.durationSeconds <= 120
  ) {
    body.durationSeconds = input.durationSeconds;
  }

  try {
    const response = await globalThis.fetch(resolveAppPath('api/voices', baseUrl), {
      method: 'POST',
      headers: buildPinHeaders(pin, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const error = await readErrorMessage(response, 'Failed to save voice profile.');
      return { ok: false, status: response.status, error };
    }
    const payload = (await response.json()) as unknown;
    const rawVoice = isPlainRecord(payload) ? payload.voice : null;
    const voice = normalizeVoiceProfile(rawVoice);
    if (!voice) {
      return { ok: false, status: 502, error: 'Server returned an invalid voice profile.' };
    }
    return { ok: true, voice };
  } catch {
    return { ok: false, status: 0, error: 'Network error while saving voice profile.' };
  }
}

export async function deleteVoiceProfile(
  id: string,
  pin: string | null,
  baseUrl: string = import.meta.env?.BASE_URL ?? '/boxingmate/',
): Promise<{ ok: boolean; status: number; error?: string }> {
  if (!isValidVoiceProfileId(id)) {
    return { ok: false, status: 400, error: 'Invalid voice profile ID.' };
  }
  try {
    const response = await globalThis.fetch(
      resolveAppPath(`api/voices/${id}`, baseUrl),
      {
        method: 'DELETE',
        headers: buildPinHeaders(pin),
      },
    );
    if (response.ok) {
      return { ok: true, status: response.status };
    }
    const error = await readErrorMessage(response, 'Failed to remove voice profile.');
    return { ok: false, status: response.status, error };
  } catch {
    return { ok: false, status: 0, error: 'Network error while removing voice profile.' };
  }
}

export async function prewarmVoiceProfileApi(
  id: string,
  pin: string | null,
  baseUrl: string = import.meta.env?.BASE_URL ?? '/boxingmate/',
): Promise<
  | {
      ok: true;
      synthesized: number;
      cached: number;
      total: number;
    }
  | { ok: false; status: number; error: string }
> {
  if (!isValidVoiceProfileId(id)) {
    return { ok: false, status: 400, error: 'Invalid voice profile ID.' };
  }
  try {
    const response = await globalThis.fetch(
      resolveAppPath(`api/voices/${id}/prewarm`, baseUrl),
      {
        method: 'POST',
        headers: buildPinHeaders(pin),
      },
    );
    if (!response.ok) {
      const error = await readErrorMessage(
        response,
        response.status === 503
          ? 'Local voice cloning server not configured — set LOCAL_VOICE_CLONE_URL in .env.'
          : 'Failed to pre-warm coaching cues.',
      );
      return { ok: false, status: response.status, error };
    }
    const payload = (await response.json()) as unknown;
    if (
      isPlainRecord(payload) &&
      typeof payload.synthesized === 'number' &&
      typeof payload.cached === 'number' &&
      typeof payload.total === 'number'
    ) {
      return {
        ok: true,
        synthesized: payload.synthesized,
        cached: payload.cached,
        total: payload.total,
      };
    }
    return { ok: false, status: 502, error: 'Invalid pre-warm response from server.' };
  } catch {
    return { ok: false, status: 0, error: 'Network error while pre-warming cues.' };
  }
}
