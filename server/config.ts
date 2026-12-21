import fs from 'node:fs';
import path from 'node:path';
import type { VoicePersonaId } from '../src/core/types.js';

export const CANONICAL_PORT = 5852;
export const DEV_API_PORT = 5853;
export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_BASE_PATH = '/boxingmate';
export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';
export const DEFAULT_OPENAI_MODEL = 'gpt-4o-mini';
export const DEFAULT_LLM_TIMEOUT_MS = 8000;

export const DEFAULT_ELEVENLABS_MODEL_ID = 'eleven_flash_v2_5';
export const DEFAULT_OPENAI_TTS_MODEL = 'gpt-4o-mini-tts';
export const DEFAULT_LOCAL_TTS_MODEL = 'kokoro';
export const DEFAULT_TTS_TIMEOUT_MS = 8000;
export const DEFAULT_VOICE_CLONE_TIMEOUT_MS = 20_000;
export const MAX_VOICE_CLONE_TIMEOUT_MS = 120_000;
export const MIN_ACCESS_PIN_LENGTH = 4;
export const MAX_ACCESS_PIN_LENGTH = 256;

export const DEFAULT_ELEVENLABS_PERSONA_VOICES: Readonly<
  Record<VoicePersonaId, string>
> = Object.freeze({
  default_male: 'pNInz6obpgDQGcFmaJgB',
  default_female: 'EXAVITQu4vr4xnSDxMaL',
  old_school_cornerman: 'TxGEqnHWrfWFTfGW9XjX',
  calm_technician: 'ErXwobaYiN019PkySvjV',
  drill_sergeant: 'VR6AewLTigWG4xSOukaG',
  zen_counterpuncher: 'onwK4e9ZLuTAKqWW03F9',
  custom: '21m00Tcm4TlvDq8ikWAM',
});

export const DEFAULT_OPENAI_TTS_VOICES: Readonly<
  Record<VoicePersonaId, string>
> = Object.freeze({
  default_male: 'ash',
  default_female: 'coral',
  old_school_cornerman: 'onyx',
  calm_technician: 'sage',
  drill_sergeant: 'fable',
  zen_counterpuncher: 'ballad',
  custom: 'alloy',
});

export type LlmProviderMode = 'auto' | 'gemini' | 'openai' | 'none';
export type ActiveLlmProvider = 'gemini' | 'openai' | 'none';

export type TtsProviderMode =
  | 'auto'
  | 'elevenlabs'
  | 'openai'
  | 'local'
  | 'none';
export type ActiveTtsProvider = 'elevenlabs' | 'openai' | 'local' | 'none';

export interface ServerConfig {
  host: string;
  port: number;
  basePath: string;
  distDir: string;
  llmProvider: LlmProviderMode;
  geminiApiKey: string;
  geminiModel: string;
  openaiApiKey: string;
  openaiModel: string;
  llmTimeoutMs: number;
  ttsProvider: TtsProviderMode;
  elevenLabsApiKey: string;
  elevenLabsModelId: string;
  elevenLabsVoiceId: string;
  elevenLabsPersonaVoices: Partial<Record<VoicePersonaId, string>>;
  openaiTtsModel: string;
  openaiTtsVoice: string;
  localTtsUrl: string;
  localTtsApiKey: string;
  localTtsModel: string;
  localTtsVoice: string;
  ttsTimeoutMs: number;
  accessPin: string | null;
  dataDir: string;
  localVoiceCloneUrl: string | null;
  localVoiceCloneApiKey: string | null;
  voiceCloneTimeoutMs: number;
}

export interface LlmStatus {
  configured: boolean;
  provider: ActiveLlmProvider;
}

export interface TtsStatus {
  configured: boolean;
  provider: ActiveTtsProvider;
}

export interface VoiceCloningStatus {
  configured: boolean;
  provider: 'local' | 'none';
}

export interface LoadServerConfigOptions {
  env?: Record<string, string | undefined>;
  cwd?: string;
  envPath?: string;
  loadDotEnv?: boolean;
}

const VALID_ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_TIMER_TIMEOUT_MS = 2_147_483_647;
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const SAFE_VOICE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_TTS_URL_LENGTH = 2048;

function stripQuotesAndComments(rawValue: string): string {
  const trimmed = rawValue.trim();
  if (trimmed === '') {
    return '';
  }

  const quote = trimmed[0];
  if ((quote === '"' || quote === "'") && trimmed.length >= 2) {
    let closingIndex = -1;
    for (let i = 1; i < trimmed.length; i += 1) {
      if (quote === '"' && trimmed[i] === '\\' && i + 1 < trimmed.length) {
        i += 1;
        continue;
      }
      if (trimmed[i] === quote) {
        closingIndex = i;
        break;
      }
    }

    if (closingIndex !== -1) {
      const trailing = trimmed.slice(closingIndex + 1).trim();
      if (trailing === '' || trailing.startsWith('#')) {
        const inner = trimmed.slice(1, closingIndex);
        if (quote === '"') {
          return inner.replace(/\\(["\\])/g, '$1');
        }
        return inner;
      }
    }
  }

  const inlineCommentIdx = trimmed.search(/\s+#/);
  const withoutComment =
    inlineCommentIdx >= 0 ? trimmed.slice(0, inlineCommentIdx) : trimmed;
  return withoutComment.trim();
}

/**
 * Minimal, dependency-free `.env` parser that skips blank lines and comments,
 * strips surrounding quotes, and ignores unsafe keys.
 */
export function parseDotEnv(content: string): Record<string, string> {
  const parsed: Record<string, string> = {};
  const normalized =
    content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  const lines = normalized.split(/\r?\n/);

  for (const rawLine of lines) {
    let line = rawLine.trim();
    if (line === '' || line.startsWith('#')) {
      continue;
    }

    if (/^export\s+/.test(line)) {
      line = line.replace(/^export\s+/, '').trim();
    }

    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }

    const key = line.slice(0, eqIndex).trim();
    if (!VALID_ENV_KEY_RE.test(key) || FORBIDDEN_KEYS.has(key)) {
      continue;
    }

    const value = stripQuotesAndComments(line.slice(eqIndex + 1));
    Object.defineProperty(parsed, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  return parsed;
}

/**
 * Reads a `.env` file and populates `targetEnv` without overwriting variables
 * already defined in `targetEnv`. Missing files are silently ignored.
 */
export function loadEnvFile(
  envPath: string,
  targetEnv?: Record<string, string | undefined>,
): Record<string, string> {
  let content: string;
  try {
    content = fs.readFileSync(envPath, 'utf8');
  } catch {
    return {};
  }

  const parsed = parseDotEnv(content);
  if (targetEnv) {
    for (const [key, value] of Object.entries(parsed)) {
      if (
        !Object.prototype.hasOwnProperty.call(targetEnv, key) ||
        targetEnv[key] === undefined
      ) {
        targetEnv[key] = value;
      }
    }
  }

  return parsed;
}

export function isUsableApiKey(key: unknown): key is string {
  if (typeof key !== 'string') {
    return false;
  }
  const trimmed = key.trim();
  return trimmed !== '' && !CONTROL_CHAR_RE.test(trimmed);
}

/**
 * Validates optional `BOXING_MATE_PIN`: rejects control chars, trims whitespace,
 * and requires at least 4 characters (up to 256). Returns `null` to leave API open.
 */
export function sanitizeAccessPin(raw: unknown): string | null {
  if (typeof raw !== 'string' || CONTROL_CHAR_RE.test(raw)) {
    return null;
  }
  const trimmed = raw.trim();
  if (
    trimmed.length < MIN_ACCESS_PIN_LENGTH ||
    trimmed.length > MAX_ACCESS_PIN_LENGTH
  ) {
    return null;
  }
  return trimmed;
}

function sanitizeDataDir(raw: unknown, cwd: string): string {
  if (typeof raw !== 'string' || CONTROL_CHAR_RE.test(raw)) {
    return path.resolve(cwd, 'data');
  }
  const trimmed = raw.trim();
  if (trimmed === '') {
    return path.resolve(cwd, 'data');
  }
  return path.resolve(cwd, trimmed);
}

/**
 * Validates voice IDs used in provider paths or payloads (rejects traversal/query chars).
 */
export function sanitizeVoiceId(raw: unknown): string {
  if (typeof raw !== 'string') {
    return '';
  }
  const trimmed = raw.trim();
  return SAFE_VOICE_ID_RE.test(trimmed) ? trimmed : '';
}

function sanitizeModelName(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') {
    return fallback;
  }
  const trimmed = raw.trim();
  if (
    trimmed === '' ||
    trimmed.length > 128 ||
    CONTROL_CHAR_RE.test(trimmed)
  ) {
    return fallback;
  }
  return trimmed;
}

/**
 * Strictly validates `LOCAL_TTS_URL` (`http:` or `https:` without credentials or control chars).
 */
export function sanitizeLocalTtsUrl(raw: unknown): string {
  if (typeof raw !== 'string') {
    return '';
  }
  if (CONTROL_CHAR_RE.test(raw)) {
    return '';
  }
  const trimmed = raw.trim();
  if (
    trimmed === '' ||
    trimmed.length > MAX_TTS_URL_LENGTH ||
    /\s/.test(trimmed) ||
    trimmed.includes('\\') ||
    !/^https?:\/\//i.test(trimmed)
  ) {
    return '';
  }

  try {
    const parsed = new URL(trimmed);
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      parsed.username !== '' ||
      parsed.password !== '' ||
      parsed.hostname === ''
    ) {
      return '';
    }
    return parsed.href.length <= MAX_TTS_URL_LENGTH ? parsed.href : '';
  } catch {
    return '';
  }
}

const MAX_BASE_PATH_LENGTH = 256;
const SAFE_BASE_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;

/**
 * Normalizes `BASE_PATH` with a leading slash and no trailing slash (`'/boxingmate'`),
 * or `''` when explicitly set to `'/'`. Rejects `:`, `%`, control chars, `.`/`..`, `\\`, and `//`.
 */
export function normalizeServerBasePath(raw: unknown): string {
  if (typeof raw !== 'string' || CONTROL_CHAR_RE.test(raw)) {
    return DEFAULT_BASE_PATH;
  }

  const trimmed = raw.trim();
  if (trimmed === '') {
    return DEFAULT_BASE_PATH;
  }
  if (trimmed === '/') {
    return '';
  }
  if (
    trimmed.length > MAX_BASE_PATH_LENGTH ||
    /\s/.test(trimmed) ||
    trimmed.includes('\\') ||
    trimmed.includes(':') ||
    trimmed.includes('%') ||
    trimmed.includes('?') ||
    trimmed.includes('#') ||
    trimmed.includes('//')
  ) {
    return DEFAULT_BASE_PATH;
  }

  const stripped = trimmed.replace(/^\/|\/$/g, '');
  if (stripped === '') {
    return '';
  }

  const segments = stripped.split('/');
  for (const segment of segments) {
    if (
      segment === '' ||
      segment === '.' ||
      segment === '..' ||
      !SAFE_BASE_SEGMENT_RE.test(segment)
    ) {
      return DEFAULT_BASE_PATH;
    }
  }

  return `/${stripped}`;
}

function parsePort(raw: string | undefined): number | null {
  if (!raw || raw.trim() === '') {
    return null;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num < 1 || num > 65535) {
    return null;
  }
  return num;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw || raw.trim() === '') {
    return fallback;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return fallback;
  }
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num <= 0) {
    return fallback;
  }
  return Math.min(num, MAX_TIMER_TIMEOUT_MS);
}

function parseLlmProviderMode(raw: string | undefined): LlmProviderMode {
  const normalized = raw?.trim().toLowerCase();
  if (
    normalized === 'auto' ||
    normalized === 'gemini' ||
    normalized === 'openai' ||
    normalized === 'none'
  ) {
    return normalized;
  }
  return 'auto';
}

function parseTtsProviderMode(raw: string | undefined): TtsProviderMode {
  const normalized = raw?.trim().toLowerCase();
  if (
    normalized === 'auto' ||
    normalized === 'elevenlabs' ||
    normalized === 'openai' ||
    normalized === 'local' ||
    normalized === 'none'
  ) {
    return normalized;
  }
  return 'auto';
}

export function resolveLlmStatus(config: ServerConfig): LlmStatus {
  const hasGemini = isUsableApiKey(config.geminiApiKey);
  const hasOpenAi = isUsableApiKey(config.openaiApiKey);

  if (config.llmProvider === 'none') {
    return { configured: false, provider: 'none' };
  }
  if (config.llmProvider === 'gemini') {
    return hasGemini
      ? { configured: true, provider: 'gemini' }
      : { configured: false, provider: 'none' };
  }
  if (config.llmProvider === 'openai') {
    return hasOpenAi
      ? { configured: true, provider: 'openai' }
      : { configured: false, provider: 'none' };
  }
  if (hasGemini) {
    return { configured: true, provider: 'gemini' };
  }
  if (hasOpenAi) {
    return { configured: true, provider: 'openai' };
  }
  return { configured: false, provider: 'none' };
}

export function resolveTtsStatus(config: ServerConfig): TtsStatus {
  const hasLocal = sanitizeLocalTtsUrl(config.localTtsUrl) !== '';
  const hasElevenLabs = isUsableApiKey(config.elevenLabsApiKey);
  const hasOpenAi = isUsableApiKey(config.openaiApiKey);

  if (config.ttsProvider === 'none') {
    return { configured: false, provider: 'none' };
  }
  if (config.ttsProvider === 'local') {
    return hasLocal
      ? { configured: true, provider: 'local' }
      : { configured: false, provider: 'none' };
  }
  if (config.ttsProvider === 'elevenlabs') {
    return hasElevenLabs
      ? { configured: true, provider: 'elevenlabs' }
      : { configured: false, provider: 'none' };
  }
  if (config.ttsProvider === 'openai') {
    return hasOpenAi
      ? { configured: true, provider: 'openai' }
      : { configured: false, provider: 'none' };
  }
  if (hasLocal) {
    return { configured: true, provider: 'local' };
  }
  if (hasElevenLabs) {
    return { configured: true, provider: 'elevenlabs' };
  }
  if (hasOpenAi) {
    return { configured: true, provider: 'openai' };
  }
  return { configured: false, provider: 'none' };
}

export function resolveVoiceCloningStatus(
  config: ServerConfig,
): VoiceCloningStatus {
  const hasLocalClone =
    typeof config.localVoiceCloneUrl === 'string' &&
    sanitizeLocalTtsUrl(config.localVoiceCloneUrl) !== '';
  return hasLocalClone
    ? { configured: true, provider: 'local' }
    : { configured: false, provider: 'none' };
}

export function createDefaultServerConfig(
  cwd: string = process.cwd(),
): ServerConfig {
  return {
    host: DEFAULT_HOST,
    port: CANONICAL_PORT,
    basePath: DEFAULT_BASE_PATH,
    distDir: path.resolve(cwd, 'dist'),
    llmProvider: 'auto',
    geminiApiKey: '',
    geminiModel: DEFAULT_GEMINI_MODEL,
    openaiApiKey: '',
    openaiModel: DEFAULT_OPENAI_MODEL,
    llmTimeoutMs: DEFAULT_LLM_TIMEOUT_MS,
    ttsProvider: 'auto',
    elevenLabsApiKey: '',
    elevenLabsModelId: DEFAULT_ELEVENLABS_MODEL_ID,
    elevenLabsVoiceId: '',
    elevenLabsPersonaVoices: {},
    openaiTtsModel: DEFAULT_OPENAI_TTS_MODEL,
    openaiTtsVoice: '',
    localTtsUrl: '',
    localTtsApiKey: '',
    localTtsModel: DEFAULT_LOCAL_TTS_MODEL,
    localTtsVoice: '',
    ttsTimeoutMs: DEFAULT_TTS_TIMEOUT_MS,
    accessPin: null,
    dataDir: path.resolve(cwd, 'data'),
    localVoiceCloneUrl: null,
    localVoiceCloneApiKey: null,
    voiceCloneTimeoutMs: DEFAULT_VOICE_CLONE_TIMEOUT_MS,
  };
}

function readElevenLabsPersonaVoices(
  env: Record<string, string | undefined>,
): Partial<Record<VoicePersonaId, string>> {
  const map: Partial<Record<VoicePersonaId, string>> = {};
  const keys: Array<[VoicePersonaId, string]> = [
    ['default_male', 'ELEVENLABS_VOICE_ID_DEFAULT_MALE'],
    ['default_female', 'ELEVENLABS_VOICE_ID_DEFAULT_FEMALE'],
    ['old_school_cornerman', 'ELEVENLABS_VOICE_ID_OLD_SCHOOL_CORNERMAN'],
    ['calm_technician', 'ELEVENLABS_VOICE_ID_CALM_TECHNICIAN'],
    ['drill_sergeant', 'ELEVENLABS_VOICE_ID_DRILL_SERGEANT'],
    ['zen_counterpuncher', 'ELEVENLABS_VOICE_ID_ZEN_COUNTERPUNCHER'],
    ['custom', 'ELEVENLABS_VOICE_ID_CUSTOM'],
  ];

  for (const [persona, envKey] of keys) {
    const clean = sanitizeVoiceId(env[envKey]);
    if (clean !== '') {
      map[persona] = clean;
    }
  }
  return map;
}

export function loadServerConfig(
  options?: LoadServerConfigOptions,
): ServerConfig {
  const cwd = options?.cwd ?? process.cwd();
  const envPath = options?.envPath ?? path.resolve(cwd, '.env');
  const useCustomEnv = options?.env !== undefined;
  const effectiveEnv: Record<string, string | undefined> = useCustomEnv
    ? { ...options.env }
    : process.env;

  if (options?.loadDotEnv !== false) {
    loadEnvFile(envPath, effectiveEnv);
  }

  const isDevApi =
    effectiveEnv.BOXING_MATE_API_DEV === '1' ||
    effectiveEnv.BOXING_MATE_API_DEV?.toLowerCase() === 'true';
  const defaultPort = isDevApi ? DEV_API_PORT : CANONICAL_PORT;
  const resolvedPort =
    parsePort(effectiveEnv.PORT) ??
    parsePort(effectiveEnv.BOXING_MATE_PORT) ??
    defaultPort;

  const host =
    effectiveEnv.BOXING_MATE_HOST?.trim() ||
    effectiveEnv.HOST?.trim() ||
    DEFAULT_HOST;

  const rawBasePath =
    effectiveEnv.BASE_PATH !== undefined && effectiveEnv.BASE_PATH.trim() !== ''
      ? effectiveEnv.BASE_PATH
      : effectiveEnv.BOXING_MATE_BASE_PATH;
  const basePath = normalizeServerBasePath(rawBasePath);

  const distDirRaw = effectiveEnv.BOXING_MATE_DIST_DIR?.trim();
  const distDir = distDirRaw
    ? path.resolve(cwd, distDirRaw)
    : path.resolve(cwd, 'dist');

  return {
    host,
    port: resolvedPort,
    basePath,
    distDir,
    llmProvider: parseLlmProviderMode(effectiveEnv.LLM_PROVIDER),
    geminiApiKey: (effectiveEnv.GEMINI_API_KEY ?? '').trim(),
    geminiModel:
      effectiveEnv.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL,
    openaiApiKey: (effectiveEnv.OPENAI_API_KEY ?? '').trim(),
    openaiModel:
      effectiveEnv.OPENAI_MODEL?.trim() || DEFAULT_OPENAI_MODEL,
    llmTimeoutMs: parsePositiveInt(
      effectiveEnv.LLM_TIMEOUT_MS,
      DEFAULT_LLM_TIMEOUT_MS,
    ),
    ttsProvider: parseTtsProviderMode(effectiveEnv.TTS_PROVIDER),
    elevenLabsApiKey: (effectiveEnv.ELEVENLABS_API_KEY ?? '').trim(),
    elevenLabsModelId: sanitizeModelName(
      effectiveEnv.ELEVENLABS_MODEL_ID,
      DEFAULT_ELEVENLABS_MODEL_ID,
    ),
    elevenLabsVoiceId: sanitizeVoiceId(effectiveEnv.ELEVENLABS_VOICE_ID),
    elevenLabsPersonaVoices: readElevenLabsPersonaVoices(effectiveEnv),
    openaiTtsModel: sanitizeModelName(
      effectiveEnv.OPENAI_TTS_MODEL,
      DEFAULT_OPENAI_TTS_MODEL,
    ),
    openaiTtsVoice: sanitizeVoiceId(effectiveEnv.OPENAI_TTS_VOICE),
    localTtsUrl: sanitizeLocalTtsUrl(effectiveEnv.LOCAL_TTS_URL),
    localTtsApiKey: (effectiveEnv.LOCAL_TTS_API_KEY ?? '').trim(),
    localTtsModel: sanitizeModelName(
      effectiveEnv.LOCAL_TTS_MODEL,
      DEFAULT_LOCAL_TTS_MODEL,
    ),
    localTtsVoice: sanitizeVoiceId(effectiveEnv.LOCAL_TTS_VOICE),
    ttsTimeoutMs: parsePositiveInt(
      effectiveEnv.TTS_TIMEOUT_MS,
      DEFAULT_TTS_TIMEOUT_MS,
    ),
    accessPin: sanitizeAccessPin(effectiveEnv.BOXING_MATE_PIN),
    dataDir: sanitizeDataDir(effectiveEnv.BOXING_MATE_DATA_DIR, cwd),
    localVoiceCloneUrl: (() => {
      const sanitized = sanitizeLocalTtsUrl(effectiveEnv.LOCAL_VOICE_CLONE_URL);
      return sanitized === '' ? null : sanitized;
    })(),
    localVoiceCloneApiKey: isUsableApiKey(
      effectiveEnv.LOCAL_VOICE_CLONE_API_KEY,
    )
      ? effectiveEnv.LOCAL_VOICE_CLONE_API_KEY.trim()
      : null,
    voiceCloneTimeoutMs: Math.min(
      parsePositiveInt(
        effectiveEnv.VOICE_CLONE_TIMEOUT_MS,
        DEFAULT_VOICE_CLONE_TIMEOUT_MS,
      ),
      MAX_VOICE_CLONE_TIMEOUT_MS,
    ),
  };
}
