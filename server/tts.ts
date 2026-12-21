import type { HttpRequestInitLike, VoicePersonaId } from '../src/core/types.js';
import {
  VOICE_PERSONAS,
  getPrimaryPersonaCuePhrases,
  type VoicePersonaDefinition,
} from '../src/core/voice.js';
import {
  DEFAULT_ELEVENLABS_PERSONA_VOICES,
  DEFAULT_OPENAI_TTS_VOICES,
  isUsableApiKey,
  resolveTtsStatus,
  sanitizeLocalTtsUrl,
  sanitizeVoiceId,
  type ActiveTtsProvider,
  type ServerConfig,
} from './config.js';
import {
  VoiceProfileNotFoundError,
  hashCueText,
  type VoiceProfileStore,
} from './voiceProfiles.js';

export const MAX_TTS_AUDIO_BYTES = 5 * 1024 * 1024;
export const MAX_TTS_CACHE_TEXT_LENGTH = 160;
export const MAX_CACHE_ENTRIES = 128;
export const MAX_CACHE_BYTES = 16 * 1024 * 1024;

export type TtsCacheStatus = 'HIT' | 'MISS' | 'BYPASS';

export interface TtsSynthesizeInput {
  text: string;
  persona: VoicePersonaId;
  voiceProfileId?: string;
}

export interface PrewarmVoiceResult {
  ok: true;
  profileId: string;
  synthesized: number;
  cached: number;
  total: number;
}

export interface TtsSynthesisResult {
  audio: Buffer;
  contentType: string;
  provider: Exclude<ActiveTtsProvider, 'none'>;
  cacheStatus?: TtsCacheStatus;
}

export interface TtsAudioCacheOptions {
  maxEntries?: number;
  maxBytes?: number;
}

interface TtsCacheEntry {
  audio: Buffer;
  contentType: string;
  provider: Exclude<ActiveTtsProvider, 'none'>;
}

/**
 * Bounded server-side LRU audio cache for short repeated coaching cues (`<= 160` chars).
 * Enforces strict entry-count (`128`) and total-byte (`16 MB`) limits.
 */
export class TtsAudioCache {
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly map = new Map<string, TtsCacheEntry>();
  private totalBytes = 0;

  constructor(options?: TtsAudioCacheOptions) {
    this.maxEntries =
      typeof options?.maxEntries === 'number' &&
      Number.isInteger(options.maxEntries) &&
      options.maxEntries > 0
        ? options.maxEntries
        : MAX_CACHE_ENTRIES;
    this.maxBytes =
      typeof options?.maxBytes === 'number' &&
      Number.isInteger(options.maxBytes) &&
      options.maxBytes > 0
        ? options.maxBytes
        : MAX_CACHE_BYTES;
  }

  get size(): number {
    return this.map.size;
  }

  get bytesUsed(): number {
    return this.totalBytes;
  }

  get(key: string): TtsCacheEntry | undefined {
    const existing = this.map.get(key);
    if (!existing) {
      return undefined;
    }
    this.map.delete(key);
    this.map.set(key, existing);
    return existing;
  }

  set(key: string, entry: TtsCacheEntry): void {
    const sizeBytes = entry.audio.byteLength;
    if (sizeBytes <= 0 || sizeBytes > this.maxBytes) {
      return;
    }
    const existing = this.map.get(key);
    if (existing) {
      this.totalBytes -= existing.audio.byteLength;
      this.map.delete(key);
    }
    while (
      this.map.size >= this.maxEntries ||
      this.totalBytes + sizeBytes > this.maxBytes
    ) {
      const oldestKey = this.map.keys().next().value as string | undefined;
      if (oldestKey === undefined) {
        break;
      }
      const evicted = this.map.get(oldestKey);
      this.map.delete(oldestKey);
      if (evicted) {
        this.totalBytes -= evicted.audio.byteLength;
      }
    }
    this.map.set(key, entry);
    this.totalBytes += sizeBytes;
  }

  deleteByPrefix(prefix: string): number {
    let removed = 0;
    for (const [key, entry] of this.map) {
      if (key.startsWith(prefix)) {
        this.map.delete(key);
        this.totalBytes -= entry.audio.byteLength;
        removed += 1;
      }
    }
    return removed;
  }

  clear(): void {
    this.map.clear();
    this.totalBytes = 0;
  }
}

export interface TtsHttpResponseLike {
  ok: boolean;
  status: number;
  headers?: { get(name: string): string | null } | Record<string, string>;
  arrayBuffer?: () => Promise<ArrayBuffer>;
  body?: ReadableStream<Uint8Array> | null;
}

export type TtsFetchLike = (
  input: string,
  init?: HttpRequestInitLike,
) => Promise<TtsHttpResponseLike>;

export class TtsUnconfiguredError extends Error {
  constructor(message = 'TTS provider is not configured.') {
    super(message);
    this.name = 'TtsUnconfiguredError';
  }
}

export class TtsTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`TTS upstream request timed out after ${timeoutMs}ms.`);
    this.name = 'TtsTimeoutError';
  }
}

export class TtsUpstreamError extends Error {
  constructor(message = 'TTS upstream synthesis failed.') {
    super(message);
    this.name = 'TtsUpstreamError';
  }
}

function readHeader(
  headers: TtsHttpResponseLike['headers'],
  name: string,
): string | null {
  if (!headers) {
    return null;
  }
  if (typeof (headers as { get?: unknown }).get === 'function') {
    return (headers as { get(k: string): string | null }).get(name);
  }
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(
    headers as Record<string, string>,
  )) {
    if (key.toLowerCase() === target && typeof value === 'string') {
      return value;
    }
  }
  return null;
}

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const SAFE_AUDIO_MIME_RE = /^audio\/[a-z0-9][a-z0-9.+-]{0,63}$/;

export function validateAudioContentType(
  rawContentType: string | null,
): string | null {
  if (
    typeof rawContentType !== 'string' ||
    CONTROL_CHAR_RE.test(rawContentType)
  ) {
    return null;
  }
  const base = rawContentType.split(';', 1)[0].trim().toLowerCase();
  if (
    base === '' ||
    base.includes(',') ||
    /\s/.test(base) ||
    base === 'audio/svg+xml'
  ) {
    return null;
  }
  if (base === 'application/octet-stream' || SAFE_AUDIO_MIME_RE.test(base)) {
    return base;
  }
  return null;
}

async function readBoundedAudio(
  response: TtsHttpResponseLike,
): Promise<Buffer> {
  const contentLengthRaw = readHeader(response.headers, 'content-length');
  if (contentLengthRaw !== null) {
    const declared = Number(contentLengthRaw);
    if (Number.isFinite(declared) && declared > MAX_TTS_AUDIO_BYTES) {
      try {
        await response.body?.cancel();
      } catch {
        // Ignore stream cancel errors
      }
      throw new TtsUpstreamError('Upstream audio payload exceeds size limit.');
    }
  }

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > MAX_TTS_AUDIO_BYTES) {
            await reader.cancel().catch(() => {});
            throw new TtsUpstreamError(
              'Upstream audio stream exceeds size limit.',
            );
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }

    const buffer = Buffer.concat(chunks);
    if (buffer.byteLength === 0) {
      throw new TtsUpstreamError('Upstream returned empty audio.');
    }
    return buffer;
  }

  if (typeof response.arrayBuffer === 'function') {
    const ab = await response.arrayBuffer();
    if (ab.byteLength === 0) {
      throw new TtsUpstreamError('Upstream returned empty audio.');
    }
    if (ab.byteLength > MAX_TTS_AUDIO_BYTES) {
      throw new TtsUpstreamError('Upstream audio payload exceeds size limit.');
    }
    return Buffer.from(ab);
  }

  throw new TtsUpstreamError('Upstream response had no readable body.');
}

function resolveElevenLabsVoiceId(
  config: ServerConfig,
  persona: VoicePersonaId,
): string {
  const personaOverride = Object.prototype.hasOwnProperty.call(
    config.elevenLabsPersonaVoices,
    persona,
  )
    ? config.elevenLabsPersonaVoices[persona]
    : undefined;

  if (personaOverride !== undefined) {
    const validOverride = sanitizeVoiceId(personaOverride);
    if (validOverride === '') {
      throw new TtsUpstreamError('Invalid ElevenLabs persona voice ID.');
    }
    return validOverride;
  }

  if (config.elevenLabsVoiceId.trim() !== '') {
    const validDefault = sanitizeVoiceId(config.elevenLabsVoiceId);
    if (validDefault === '') {
      throw new TtsUpstreamError('Invalid ElevenLabs default voice ID.');
    }
    return validDefault;
  }

  return Object.prototype.hasOwnProperty.call(
    DEFAULT_ELEVENLABS_PERSONA_VOICES,
    persona,
  )
    ? DEFAULT_ELEVENLABS_PERSONA_VOICES[persona]
    : DEFAULT_ELEVENLABS_PERSONA_VOICES.default_male;
}

function resolveOpenAiVoice(
  overrideVoice: string,
  persona: VoicePersonaId,
): string {
  if (overrideVoice.trim() !== '') {
    const clean = sanitizeVoiceId(overrideVoice);
    if (clean === '') {
      throw new TtsUpstreamError('Invalid TTS voice identifier.');
    }
    return clean;
  }
  return Object.prototype.hasOwnProperty.call(
    DEFAULT_OPENAI_TTS_VOICES,
    persona,
  )
    ? DEFAULT_OPENAI_TTS_VOICES[persona]
    : DEFAULT_OPENAI_TTS_VOICES.default_male;
}

async function runWithAbortTimeout<T>(
  timeoutMs: number,
  work: (signal: AbortSignal | undefined) => Promise<T>,
): Promise<T> {
  const controller =
    typeof AbortController !== 'undefined' ? new AbortController() : null;
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeoutHandle = setTimeout(() => {
      controller?.abort();
      reject(new TtsTimeoutError(timeoutMs));
    }, timeoutMs);
  });

  const workPromise = work(controller?.signal);
  // Prevent unhandled rejection if timeout settles the race first and workPromise rejects later.
  workPromise.catch(() => {});

  try {
    return await Promise.race([workPromise, timeoutPromise]);
  } finally {
    if (timeoutHandle !== undefined) {
      clearTimeout(timeoutHandle);
    }
  }
}

function getPersonaDefinition(persona: VoicePersonaId): VoicePersonaDefinition {
  return Object.prototype.hasOwnProperty.call(VOICE_PERSONAS, persona)
    ? VOICE_PERSONAS[persona]
    : VOICE_PERSONAS.default_male;
}

async function synthesizeClonedSpeech(
  input: TtsSynthesizeInput & { voiceProfileId: string },
  config: ServerConfig,
  fetchImpl?: TtsFetchLike,
  cache?: TtsAudioCache,
  voiceProfiles?: VoiceProfileStore,
): Promise<TtsSynthesisResult> {
  if (!voiceProfiles) {
    throw new TtsUnconfiguredError('Voice profile storage is not configured.');
  }

  const profileWithSample = await voiceProfiles.getProfileWithSample(
    input.voiceProfileId,
  );
  if (!profileWithSample) {
    throw new VoiceProfileNotFoundError();
  }

  const isLongSummary = input.text.length > MAX_TTS_CACHE_TEXT_LENGTH;
  const textHash = hashCueText(input.text);
  const cacheKey = `clone:${profileWithSample.profile.id}:${textHash}`;

  if (!isLongSummary) {
    const memoryHit = cache?.get(cacheKey);
    if (memoryHit) {
      return {
        audio: memoryHit.audio,
        contentType: memoryHit.contentType,
        provider: memoryHit.provider,
        cacheStatus: 'HIT',
      };
    }

    const diskHit = await voiceProfiles.readCachedClip(
      profileWithSample.profile.id,
      input.text,
    );
    if (diskHit) {
      cache?.set(cacheKey, diskHit);
      return {
        audio: diskHit.audio,
        contentType: diskHit.contentType,
        provider: diskHit.provider,
        cacheStatus: 'HIT',
      };
    }
  }

  const cloneUrl = sanitizeLocalTtsUrl(config.localVoiceCloneUrl);
  if (cloneUrl === '') {
    throw new TtsUnconfiguredError('Local voice cloning server not configured');
  }

  const fetchFn: TtsFetchLike | undefined =
    fetchImpl ??
    (typeof globalThis.fetch === 'function'
      ? (globalThis.fetch.bind(globalThis) as unknown as TtsFetchLike)
      : undefined);
  if (!fetchFn) {
    throw new TtsUpstreamError('Fetch implementation is unavailable.');
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'audio/mpeg, audio/wav, audio/*, application/octet-stream',
  };
  if (isUsableApiKey(config.localVoiceCloneApiKey)) {
    headers.Authorization = `Bearer ${config.localVoiceCloneApiKey.trim()}`;
  }

  const body = JSON.stringify({
    text: input.text,
    persona: input.persona,
    voiceProfileId: profileWithSample.profile.id,
    sampleBase64: profileWithSample.sampleBase64,
    sampleMimeType: profileWithSample.sampleMimeType,
    sampleFileName: profileWithSample.sampleFileName,
  });

  const result = await runWithAbortTimeout(
    config.voiceCloneTimeoutMs,
    async (signal) => {
      let response: TtsHttpResponseLike;
      try {
        response = await fetchFn(cloneUrl, {
          method: 'POST',
          headers,
          body,
          signal,
        });
      } catch (err) {
        if (err instanceof TtsTimeoutError) {
          throw err;
        }
        throw new TtsUpstreamError('Voice cloning upstream network failure.');
      }

      if (!response.ok) {
        throw new TtsUpstreamError(
          `Voice cloning upstream returned HTTP ${response.status}.`,
        );
      }

      const contentType = validateAudioContentType(
        readHeader(response.headers, 'content-type'),
      );
      if (!contentType) {
        try {
          await response.body?.cancel();
        } catch {
          // Ignore stream cancel errors
        }
        throw new TtsUpstreamError(
          'Voice cloning upstream returned non-audio content.',
        );
      }

      const audio = await readBoundedAudio(response);
      return {
        audio,
        contentType,
        provider: 'local' as const,
      };
    },
  );

  if (!isLongSummary) {
    const persisted = await voiceProfiles.writeCachedClip(
      profileWithSample.profile.id,
      input.text,
      result.audio,
      result.contentType,
    );
    if (persisted) {
      cache?.set(cacheKey, result);
    }
    return {
      ...result,
      cacheStatus: 'MISS',
    };
  }

  return {
    ...result,
    cacheStatus: 'BYPASS',
  };
}

export async function prewarmVoiceProfile(
  profileId: string,
  config: ServerConfig,
  voiceProfiles: VoiceProfileStore,
  fetchImpl?: TtsFetchLike,
  cache?: TtsAudioCache,
): Promise<PrewarmVoiceResult> {
  const existing = await voiceProfiles.getProfileWithSample(profileId);
  if (!existing) {
    throw new VoiceProfileNotFoundError();
  }

  if (sanitizeLocalTtsUrl(config.localVoiceCloneUrl) === '') {
    throw new TtsUnconfiguredError('Local voice cloning server not configured');
  }

  const phrases = getPrimaryPersonaCuePhrases('custom').filter(
    (phrase) => phrase.length > 0 && phrase.length <= MAX_TTS_CACHE_TEXT_LENGTH,
  );

  let synthesized = 0;
  let cached = 0;

  for (const text of phrases) {
    const res = await synthesizeClonedSpeech(
      { text, persona: 'custom', voiceProfileId: profileId },
      config,
      fetchImpl,
      cache,
      voiceProfiles,
    );
    if (res.cacheStatus === 'HIT') {
      cached += 1;
    } else {
      synthesized += 1;
    }
  }

  const total = phrases.length;
  const updated = await voiceProfiles.updatePrewarmedCount(
    profileId,
    synthesized + cached,
  );
  if (!updated) {
    throw new VoiceProfileNotFoundError();
  }

  return {
    ok: true,
    profileId,
    synthesized,
    cached,
    total,
  };
}

export async function synthesizeServerSpeech(
  input: TtsSynthesizeInput,
  config: ServerConfig,
  fetchImpl?: TtsFetchLike,
  cache?: TtsAudioCache,
  voiceProfiles?: VoiceProfileStore,
): Promise<TtsSynthesisResult> {
  if (input.voiceProfileId !== undefined) {
    return synthesizeClonedSpeech(
      { ...input, voiceProfileId: input.voiceProfileId },
      config,
      fetchImpl,
      cache,
      voiceProfiles,
    );
  }

  const status = resolveTtsStatus(config);
  if (!status.configured || status.provider === 'none') {
    throw new TtsUnconfiguredError();
  }

  const provider = status.provider;
  const personaDef = getPersonaDefinition(input.persona);

  let model: string;
  let voice: string;
  let targetUrl: string;
  let headers: Record<string, string>;
  let body: string;

  if (provider === 'elevenlabs') {
    voice = resolveElevenLabsVoiceId(config, input.persona);
    model = config.elevenLabsModelId;
    targetUrl = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}`;
    headers = {
      'Content-Type': 'application/json',
      Accept: 'audio/mpeg',
      'xi-api-key': config.elevenLabsApiKey.trim(),
    };
    body = JSON.stringify({
      text: input.text,
      model_id: model,
      voice_settings: {
        stability: personaDef.elevenLabsSettings.stability,
        similarity_boost: personaDef.elevenLabsSettings.similarityBoost,
        style: personaDef.elevenLabsSettings.style,
        use_speaker_boost: personaDef.elevenLabsSettings.useSpeakerBoost,
      },
    });
  } else if (provider === 'openai') {
    voice = resolveOpenAiVoice(config.openaiTtsVoice, input.persona);
    model = config.openaiTtsModel;
    targetUrl = 'https://api.openai.com/v1/audio/speech';
    headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.openaiApiKey.trim()}`,
    };
    const openaiPayload: Record<string, unknown> = {
      model,
      input: input.text,
      voice,
      response_format: 'mp3',
    };
    if (model === 'gpt-4o-mini-tts' || model.startsWith('gpt-4o-')) {
      openaiPayload.instructions = personaDef.ttsInstructions;
    }
    body = JSON.stringify(openaiPayload);
  } else {
    const safeUrl = sanitizeLocalTtsUrl(config.localTtsUrl);
    if (safeUrl === '') {
      throw new TtsUnconfiguredError('Local TTS URL is invalid or missing.');
    }
    voice = resolveOpenAiVoice(config.localTtsVoice, input.persona);
    model = config.localTtsModel;
    targetUrl = safeUrl;
    headers = {
      'Content-Type': 'application/json',
      Accept: 'audio/mpeg, audio/wav, audio/*, application/octet-stream',
    };
    if (isUsableApiKey(config.localTtsApiKey)) {
      headers.Authorization = `Bearer ${config.localTtsApiKey.trim()}`;
    }
    body = JSON.stringify({
      model,
      input: input.text,
      voice,
      persona: input.persona,
      response_format: 'mp3',
    });
  }

  const isLongSummary = input.text.length > MAX_TTS_CACHE_TEXT_LENGTH;
  const cacheEligible = Boolean(cache) && !isLongSummary;
  const cacheKey = `${provider}:${model}:${voice}:${input.persona}:${input.text}`;

  if (cacheEligible && cache) {
    const cached = cache.get(cacheKey);
    if (cached) {
      return {
        audio: cached.audio,
        contentType: cached.contentType,
        provider: cached.provider,
        cacheStatus: 'HIT',
      };
    }
  }

  const fetchFn: TtsFetchLike | undefined =
    fetchImpl ??
    (typeof globalThis.fetch === 'function'
      ? (globalThis.fetch.bind(globalThis) as unknown as TtsFetchLike)
      : undefined);

  if (!fetchFn) {
    throw new TtsUpstreamError('Fetch implementation is unavailable.');
  }

  const result = await runWithAbortTimeout(
    config.ttsTimeoutMs,
    async (signal) => {
      let response: TtsHttpResponseLike;
      try {
        response = await fetchFn(targetUrl, {
          method: 'POST',
          headers,
          body,
          signal,
        });
      } catch (err) {
        if (err instanceof TtsTimeoutError) {
          throw err;
        }
        throw new TtsUpstreamError('TTS upstream network failure.');
      }

      if (!response.ok) {
        throw new TtsUpstreamError(
          `TTS upstream returned HTTP ${response.status}.`,
        );
      }

      const contentType = validateAudioContentType(
        readHeader(response.headers, 'content-type'),
      );
      if (!contentType) {
        try {
          await response.body?.cancel();
        } catch {
          // Ignore stream cancel errors
        }
        throw new TtsUpstreamError('TTS upstream returned non-audio content.');
      }

      const audio = await readBoundedAudio(response);
      return {
        audio,
        contentType,
        provider,
      };
    },
  );

  if (cacheEligible && cache) {
    cache.set(cacheKey, result);
    return {
      ...result,
      cacheStatus: 'MISS',
    };
  }

  return {
    ...result,
    cacheStatus: isLongSummary ? 'BYPASS' : 'MISS',
  };
}
