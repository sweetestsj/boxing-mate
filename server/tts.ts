import type { HttpRequestInitLike, VoicePersonaId } from '../src/core/types.js';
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

export const MAX_TTS_AUDIO_BYTES = 5 * 1024 * 1024;

export interface TtsSynthesizeInput {
  text: string;
  persona: VoicePersonaId;
}

export interface TtsSynthesisResult {
  audio: Buffer;
  contentType: string;
  provider: Exclude<ActiveTtsProvider, 'none'>;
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

export async function synthesizeServerSpeech(
  input: TtsSynthesizeInput,
  config: ServerConfig,
  fetchImpl?: TtsFetchLike,
): Promise<TtsSynthesisResult> {
  const status = resolveTtsStatus(config);
  if (!status.configured || status.provider === 'none') {
    throw new TtsUnconfiguredError();
  }

  const fetchFn: TtsFetchLike | undefined =
    fetchImpl ??
    (typeof globalThis.fetch === 'function'
      ? (globalThis.fetch.bind(globalThis) as unknown as TtsFetchLike)
      : undefined);

  if (!fetchFn) {
    throw new TtsUpstreamError('Fetch implementation is unavailable.');
  }

  const provider = status.provider;

  let targetUrl: string;
  let headers: Record<string, string>;
  let body: string;

  if (provider === 'elevenlabs') {
    const voiceId = resolveElevenLabsVoiceId(config, input.persona);
    targetUrl = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`;
    headers = {
      'Content-Type': 'application/json',
      Accept: 'audio/mpeg',
      'xi-api-key': config.elevenLabsApiKey.trim(),
    };
    body = JSON.stringify({
      text: input.text,
      model_id: config.elevenLabsModelId,
    });
  } else if (provider === 'openai') {
    const voice = resolveOpenAiVoice(config.openaiTtsVoice, input.persona);
    targetUrl = 'https://api.openai.com/v1/audio/speech';
    headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.openaiApiKey.trim()}`,
    };
    body = JSON.stringify({
      model: config.openaiTtsModel,
      input: input.text,
      voice,
      response_format: 'mp3',
    });
  } else {
    const safeUrl = sanitizeLocalTtsUrl(config.localTtsUrl);
    if (safeUrl === '') {
      throw new TtsUnconfiguredError('Local TTS URL is invalid or missing.');
    }
    const voice = resolveOpenAiVoice(config.localTtsVoice, input.persona);
    targetUrl = safeUrl;
    headers = {
      'Content-Type': 'application/json',
      Accept: 'audio/mpeg, audio/wav, audio/*, application/octet-stream',
    };
    if (isUsableApiKey(config.localTtsApiKey)) {
      headers.Authorization = `Bearer ${config.localTtsApiKey.trim()}`;
    }
    body = JSON.stringify({
      model: config.localTtsModel,
      input: input.text,
      voice,
      persona: input.persona,
      response_format: 'mp3',
    });
  }

  return runWithAbortTimeout(config.ttsTimeoutMs, async (signal) => {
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
  });
}
