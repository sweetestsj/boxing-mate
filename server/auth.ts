import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';

export const PIN_HEADER_NAME = 'x-boxing-mate-pin';
export const MAX_PIN_FAILURES = 10;
export const PIN_WINDOW_MS = 5 * 60 * 1000;
export const MAX_TRACKED_IPS = 1024;

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;

interface RateLimitEntry {
  failures: number;
  windowStartMs: number;
}

export interface RateLimitCheckResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

export interface PinRateLimiterOptions {
  maxFailures?: number;
  windowMs?: number;
  maxEntries?: number;
  nowMs?: () => number;
}

function sha256Digest(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

/**
 * Constant-time PIN verification. Both expected and supplied values are hashed
 * with SHA-256 first so differing lengths never leak timing information.
 */
export function verifyPinConstantTime(
  expectedPin: string,
  suppliedPin: unknown,
): boolean {
  const isCandidateValid =
    typeof suppliedPin === 'string' &&
    suppliedPin.length > 0 &&
    !CONTROL_CHAR_RE.test(suppliedPin);
  const expectedDigest = sha256Digest(expectedPin);
  const suppliedDigest = sha256Digest(isCandidateValid ? suppliedPin : '');
  const digestsMatch = crypto.timingSafeEqual(expectedDigest, suppliedDigest);
  return isCandidateValid && digestsMatch;
}

/**
 * Extracts the direct TCP peer IP address. Deliberately ignores `X-Forwarded-For`
 * so untrusted clients cannot spoof arbitrary headers to bypass rate limiting.
 */
export function getClientIp(req: IncomingMessage): string {
  const remote = req.socket?.remoteAddress;
  if (typeof remote !== 'string' || remote.trim() === '') {
    return 'unknown';
  }
  const trimmed = remote.trim();
  return trimmed.startsWith('::ffff:') ? trimmed.slice('::ffff:'.length) : trimmed;
}

export interface PinHeaderResult {
  present: boolean;
  duplicate: boolean;
  value: string | null;
}

/**
 * Reads a single unambiguous `X-Boxing-Mate-Pin` header value.
 * Inspects `req.rawHeaders` so duplicate headers are detected even when Node's
 * HTTP parser comma-joins them into a single string on `req.headers`.
 */
export function readPinHeader(req: IncomingMessage): PinHeaderResult {
  if (Array.isArray(req.rawHeaders)) {
    let matchCount = 0;
    let matchedValue: string | null = null;
    for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
      const name = req.rawHeaders[i];
      if (typeof name === 'string' && name.toLowerCase() === PIN_HEADER_NAME) {
        matchCount += 1;
        if (matchCount > 1) {
          return { present: true, duplicate: true, value: null };
        }
        const val = req.rawHeaders[i + 1];
        matchedValue = typeof val === 'string' ? val.trim() : null;
      }
    }
    if (matchCount === 0) {
      return { present: false, duplicate: false, value: null };
    }
    return { present: true, duplicate: false, value: matchedValue };
  }

  const raw = req.headers[PIN_HEADER_NAME];
  if (raw === undefined) {
    return { present: false, duplicate: false, value: null };
  }
  if (Array.isArray(raw)) {
    return { present: true, duplicate: true, value: null };
  }
  return { present: true, duplicate: false, value: raw.trim() };
}

/**
 * Bounded in-memory per-IP failed PIN attempt rate limiter.
 * Enforces a hard upper bound on tracked IPs (`maxEntries = 1024`) to prevent memory exhaustion.
 */
export class PinRateLimiter {
  private readonly maxFailures: number;
  private readonly windowMs: number;
  private readonly maxEntries: number;
  private readonly nowMs: () => number;
  private readonly entries = new Map<string, RateLimitEntry>();

  constructor(options?: PinRateLimiterOptions) {
    this.maxFailures =
      typeof options?.maxFailures === 'number' &&
      Number.isInteger(options.maxFailures) &&
      options.maxFailures > 0
        ? options.maxFailures
        : MAX_PIN_FAILURES;
    this.windowMs =
      typeof options?.windowMs === 'number' &&
      Number.isFinite(options.windowMs) &&
      options.windowMs > 0
        ? options.windowMs
        : PIN_WINDOW_MS;
    this.maxEntries =
      typeof options?.maxEntries === 'number' &&
      Number.isInteger(options.maxEntries) &&
      options.maxEntries > 0
        ? options.maxEntries
        : MAX_TRACKED_IPS;
    this.nowMs = options?.nowMs ?? (() => Date.now());
  }

  get size(): number {
    return this.entries.size;
  }

  check(ip: string): RateLimitCheckResult {
    const now = this.nowMs();
    const entry = this.entries.get(ip);
    if (!entry) {
      return { allowed: true, retryAfterSeconds: 0 };
    }
    const elapsed = now - entry.windowStartMs;
    if (elapsed >= this.windowMs) {
      this.entries.delete(ip);
      return { allowed: true, retryAfterSeconds: 0 };
    }
    if (entry.failures >= this.maxFailures) {
      const remainingMs = this.windowMs - elapsed;
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil(remainingMs / 1000)),
      };
    }
    return { allowed: true, retryAfterSeconds: 0 };
  }

  recordFailure(ip: string): RateLimitCheckResult {
    const now = this.nowMs();
    const existing = this.entries.get(ip);
    if (existing && now - existing.windowStartMs < this.windowMs) {
      const updated: RateLimitEntry = {
        failures: existing.failures + 1,
        windowStartMs: existing.windowStartMs,
      };
      this.entries.delete(ip);
      this.entries.set(ip, updated);
      if (updated.failures >= this.maxFailures) {
        const remainingMs = this.windowMs - (now - updated.windowStartMs);
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil(remainingMs / 1000)),
        };
      }
      return { allowed: true, retryAfterSeconds: 0 };
    }

    if (this.entries.size >= this.maxEntries) {
      this.pruneExpired(now);
    }
    while (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value as string | undefined;
      if (oldestKey === undefined) {
        break;
      }
      this.entries.delete(oldestKey);
    }

    this.entries.set(ip, { failures: 1, windowStartMs: now });
    return { allowed: true, retryAfterSeconds: 0 };
  }

  recordSuccess(ip: string): void {
    this.entries.delete(ip);
  }

  clear(): void {
    this.entries.clear();
  }

  private pruneExpired(now: number): void {
    for (const [key, entry] of this.entries) {
      if (now - entry.windowStartMs >= this.windowMs) {
        this.entries.delete(key);
      }
    }
  }
}
