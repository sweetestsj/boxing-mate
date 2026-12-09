import fs from 'node:fs';
import path from 'node:path';

export const CANONICAL_PORT = 5852;
export const DEV_API_PORT = 5853;
export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';
export const DEFAULT_OPENAI_MODEL = 'gpt-4o-mini';
export const DEFAULT_LLM_TIMEOUT_MS = 8000;

export type LlmProviderMode = 'auto' | 'gemini' | 'openai' | 'none';
export type ActiveLlmProvider = 'gemini' | 'openai' | 'none';

export interface ServerConfig {
  host: string;
  port: number;
  distDir: string;
  llmProvider: LlmProviderMode;
  geminiApiKey: string;
  geminiModel: string;
  openaiApiKey: string;
  openaiModel: string;
  llmTimeoutMs: number;
}

export interface LlmStatus {
  configured: boolean;
  provider: ActiveLlmProvider;
}

export interface LoadServerConfigOptions {
  env?: Record<string, string | undefined>;
  cwd?: string;
  envPath?: string;
  loadDotEnv?: boolean;
}

const VALID_ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function stripQuotesAndComments(rawValue: string): string {
  const trimmed = rawValue.trim();
  if (trimmed === '') {
    return '';
  }

  const quote = trimmed[0];
  if ((quote === '"' || quote === "'") && trimmed.length >= 2) {
    // Find matching closing quote (respecting backslash escapes in double quotes)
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

  // Unquoted value: strip inline comment preceded by whitespace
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

const MAX_TIMER_TIMEOUT_MS = 2_147_483_647;
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;

function isUsableApiKey(key: string): boolean {
  if (typeof key !== 'string') {
    return false;
  }
  const trimmed = key.trim();
  return trimmed !== '' && !CONTROL_CHAR_RE.test(trimmed);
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

export function createDefaultServerConfig(
  cwd: string = process.cwd(),
): ServerConfig {
  return {
    host: DEFAULT_HOST,
    port: CANONICAL_PORT,
    distDir: path.resolve(cwd, 'dist'),
    llmProvider: 'auto',
    geminiApiKey: '',
    geminiModel: DEFAULT_GEMINI_MODEL,
    openaiApiKey: '',
    openaiModel: DEFAULT_OPENAI_MODEL,
    llmTimeoutMs: DEFAULT_LLM_TIMEOUT_MS,
  };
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

  const distDirRaw = effectiveEnv.BOXING_MATE_DIST_DIR?.trim();
  const distDir = distDirRaw
    ? path.resolve(cwd, distDirRaw)
    : path.resolve(cwd, 'dist');

  return {
    host,
    port: resolvedPort,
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
  };
}
