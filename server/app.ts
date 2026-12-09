import fs from 'node:fs/promises';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import {
  ROUND_DURATIONS_SECONDS,
  VOICE_PERSONA_IDS,
  type CornermanSummary,
  type FetchLike,
  type HeadMovementRating,
  type RoundDurationSeconds,
  type RoundTelemetry,
  type SummaryRequest,
  type VoicePersonaId,
} from '../src/core/types.js';
import {
  createDefaultServerConfig,
  resolveLlmStatus,
  type ServerConfig,
} from './config.js';
import {
  createServerSummaryGenerator,
  type ServerSummaryGenerator,
} from './llmSummary.js';

export const MAX_SUMMARY_BODY_BYTES = 64 * 1024;

export interface BoxingMateServerOptions {
  config?: Partial<ServerConfig>;
  fetch?: FetchLike;
  generateSummary?: ServerSummaryGenerator;
}

const MIME_TYPES: Readonly<Record<string, string>> = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.mp3': 'audio/mpeg',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
});

const HEAD_MOVEMENT_RATINGS: ReadonlySet<HeadMovementRating> = new Set([
  'low',
  'moderate',
  'high',
]);

class PayloadTooLargeError extends Error {
  constructor() {
    super(`Request body exceeds ${MAX_SUMMARY_BODY_BYTES} bytes`);
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function getOwn(record: Record<string, unknown>, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(record, key)
    ? record[key]
    : undefined;
}

function readOptionalNonNegativeNumber(
  record: Record<string, unknown>,
  key: string,
  fallback: number,
  maxValue = Number.POSITIVE_INFINITY,
): { ok: true; value: number } | { ok: false } {
  const raw = getOwn(record, key);
  if (raw === undefined) {
    return { ok: true, value: fallback };
  }
  if (
    typeof raw !== 'number' ||
    !Number.isFinite(raw) ||
    raw < 0 ||
    raw > maxValue
  ) {
    return { ok: false };
  }
  return { ok: true, value: raw };
}

function readOptionalArray<T>(
  record: Record<string, unknown>,
  key: string,
): { ok: true; value: T[] } | { ok: false } {
  const raw = getOwn(record, key);
  if (raw === undefined) {
    return { ok: true, value: [] };
  }
  if (!Array.isArray(raw)) {
    return { ok: false };
  }
  return { ok: true, value: raw as T[] };
}

function validateSummaryRequest(
  payload: unknown,
): { ok: true; value: SummaryRequest } | { ok: false; error: string } {
  if (!isPlainRecord(payload)) {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }

  const persona = getOwn(payload, 'persona');
  if (
    typeof persona !== 'string' ||
    !(VOICE_PERSONA_IDS as readonly string[]).includes(persona)
  ) {
    return { ok: false, error: 'Invalid or missing voice persona.' };
  }

  const rawTelemetry = getOwn(payload, 'telemetry');
  if (!isPlainRecord(rawTelemetry)) {
    return { ok: false, error: 'Missing or invalid telemetry object.' };
  }

  const roundDurationSeconds = getOwn(rawTelemetry, 'roundDurationSeconds');
  if (
    typeof roundDurationSeconds !== 'number' ||
    !Number.isFinite(roundDurationSeconds) ||
    !(ROUND_DURATIONS_SECONDS as readonly number[]).includes(
      roundDurationSeconds,
    )
  ) {
    return {
      ok: false,
      error: 'telemetry.roundDurationSeconds must be 60, 120, or 180.',
    };
  }

  const elapsedSeconds = readOptionalNonNegativeNumber(
    rawTelemetry,
    'elapsedSeconds',
    0,
  );
  const totalPunches = readOptionalNonNegativeNumber(
    rawTelemetry,
    'totalPunches',
    0,
  );
  const leftPunches = readOptionalNonNegativeNumber(
    rawTelemetry,
    'leftPunches',
    0,
  );
  const rightPunches = readOptionalNonNegativeNumber(
    rawTelemetry,
    'rightPunches',
    0,
  );
  const punchesPerMinute = readOptionalNonNegativeNumber(
    rawTelemetry,
    'punchesPerMinute',
    0,
  );
  const earlyHalfPpm = readOptionalNonNegativeNumber(
    rawTelemetry,
    'earlyHalfPpm',
    0,
  );
  const lateHalfPpm = readOptionalNonNegativeNumber(
    rawTelemetry,
    'lateHalfPpm',
    0,
  );
  const paceDropOffPercent = readOptionalNonNegativeNumber(
    rawTelemetry,
    'paceDropOffPercent',
    0,
  );
  const guardDisciplinePercent = readOptionalNonNegativeNumber(
    rawTelemetry,
    'guardDisciplinePercent',
    100,
    100,
  );
  const guardDropCount = readOptionalNonNegativeNumber(
    rawTelemetry,
    'guardDropCount',
    0,
  );
  const leftGuardDropCount = readOptionalNonNegativeNumber(
    rawTelemetry,
    'leftGuardDropCount',
    0,
  );
  const rightGuardDropCount = readOptionalNonNegativeNumber(
    rawTelemetry,
    'rightGuardDropCount',
    0,
  );
  const lullCount = readOptionalNonNegativeNumber(rawTelemetry, 'lullCount', 0);
  const longestLullSeconds = readOptionalNonNegativeNumber(
    rawTelemetry,
    'longestLullSeconds',
    0,
  );
  const headMovementVariance = readOptionalNonNegativeNumber(
    rawTelemetry,
    'headMovementVariance',
    0,
  );

  if (
    !elapsedSeconds.ok ||
    !totalPunches.ok ||
    !leftPunches.ok ||
    !rightPunches.ok ||
    !punchesPerMinute.ok ||
    !earlyHalfPpm.ok ||
    !lateHalfPpm.ok ||
    !paceDropOffPercent.ok ||
    !guardDisciplinePercent.ok ||
    !guardDropCount.ok ||
    !leftGuardDropCount.ok ||
    !rightGuardDropCount.ok ||
    !lullCount.ok ||
    !longestLullSeconds.ok ||
    !headMovementVariance.ok
  ) {
    return { ok: false, error: 'Invalid numeric field in telemetry.' };
  }

  const rawHeadMovement = getOwn(rawTelemetry, 'headMovementRating');
  let headMovementRating: HeadMovementRating = 'low';
  if (rawHeadMovement !== undefined) {
    if (
      typeof rawHeadMovement !== 'string' ||
      !HEAD_MOVEMENT_RATINGS.has(rawHeadMovement as HeadMovementRating)
    ) {
      return { ok: false, error: 'Invalid telemetry.headMovementRating.' };
    }
    headMovementRating = rawHeadMovement as HeadMovementRating;
  }

  const punchEvents = readOptionalArray<RoundTelemetry['punchEvents'][number]>(
    rawTelemetry,
    'punchEvents',
  );
  const guardDropEvents = readOptionalArray<
    RoundTelemetry['guardDropEvents'][number]
  >(rawTelemetry, 'guardDropEvents');
  const cuesDelivered = readOptionalArray<
    RoundTelemetry['cuesDelivered'][number]
  >(rawTelemetry, 'cuesDelivered');

  if (!punchEvents.ok || !guardDropEvents.ok || !cuesDelivered.ok) {
    return { ok: false, error: 'Invalid event array in telemetry.' };
  }

  const telemetry: RoundTelemetry = {
    roundDurationSeconds: roundDurationSeconds as RoundDurationSeconds,
    elapsedSeconds: elapsedSeconds.value,
    totalPunches: totalPunches.value,
    leftPunches: leftPunches.value,
    rightPunches: rightPunches.value,
    punchEvents: punchEvents.value,
    punchesPerMinute: punchesPerMinute.value,
    earlyHalfPpm: earlyHalfPpm.value,
    lateHalfPpm: lateHalfPpm.value,
    paceDropOffPercent: paceDropOffPercent.value,
    guardDisciplinePercent: guardDisciplinePercent.value,
    guardDropCount: guardDropCount.value,
    leftGuardDropCount: leftGuardDropCount.value,
    rightGuardDropCount: rightGuardDropCount.value,
    guardDropEvents: guardDropEvents.value,
    lullCount: lullCount.value,
    longestLullSeconds: longestLullSeconds.value,
    headMovementVariance: headMovementVariance.value,
    headMovementRating,
    cuesDelivered: cuesDelivered.value,
  };

  return {
    ok: true,
    value: {
      telemetry,
      persona: persona as VoicePersonaId,
    },
  };
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
  options?: { headOnly?: boolean; allow?: string; closeConnection?: boolean },
): void {
  if (res.writableEnded) {
    return;
  }
  const serialized = JSON.stringify(body);
  const headers: Record<string, string | number> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(serialized),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  if (options?.allow) {
    headers.Allow = options.allow;
  }
  if (options?.closeConnection) {
    headers.Connection = 'close';
  }
  res.writeHead(statusCode, headers);
  if (options?.headOnly) {
    res.end();
  } else {
    res.end(serialized);
  }
}

async function readRequestBody(req: IncomingMessage): Promise<string> {
  const contentLengthHeader = req.headers['content-length'];
  if (typeof contentLengthHeader === 'string') {
    const declaredLength = Number(contentLengthHeader);
    if (
      Number.isFinite(declaredLength) &&
      declaredLength > MAX_SUMMARY_BODY_BYTES
    ) {
      req.resume();
      throw new PayloadTooLargeError();
    }
  }

  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let tooLarge = false;

    req.on('data', (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > MAX_SUMMARY_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        if (totalBytes > MAX_SUMMARY_BODY_BYTES * 16) {
          req.destroy();
          reject(new PayloadTooLargeError());
        }
        return;
      }
      if (!tooLarge) {
        chunks.push(buf);
      }
    });

    req.on('end', () => {
      if (tooLarge) {
        reject(new PayloadTooLargeError());
        return;
      }
      resolve(Buffer.concat(chunks).toString('utf8'));
    });

    req.on('error', (err) => {
      reject(err);
    });
  });
}

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] ?? 'application/octet-stream';
}

function isInsideRoot(targetPath: string, rootPath: string): boolean {
  return (
    targetPath === rootPath || targetPath.startsWith(rootPath + path.sep)
  );
}

function extractRawRequestPath(rawUrl: string): string {
  const qIndex = rawUrl.indexOf('?');
  const hIndex = rawUrl.indexOf('#');
  let end = rawUrl.length;
  if (qIndex >= 0 && qIndex < end) {
    end = qIndex;
  }
  if (hIndex >= 0 && hIndex < end) {
    end = hIndex;
  }
  return rawUrl.slice(0, end);
}

function hasUnsafePathTokens(rawOrDecodedPath: string): 'nul' | 'traversal' | null {
  if (rawOrDecodedPath.includes('\0') || /%00/i.test(rawOrDecodedPath)) {
    return 'nul';
  }
  if (
    rawOrDecodedPath.includes('\\') ||
    /%5c/i.test(rawOrDecodedPath) ||
    /%2e%2e/i.test(rawOrDecodedPath)
  ) {
    return 'traversal';
  }
  const segments = rawOrDecodedPath.split('/');
  for (const segment of segments) {
    const lowered = segment.toLowerCase();
    if (
      lowered === '..' ||
      lowered === '.%2e' ||
      lowered === '%2e.'
    ) {
      return 'traversal';
    }
  }
  return null;
}

async function resolveSafeFileInsideDist(
  candidatePath: string,
  realDistRoot: string,
): Promise<
  | { status: 'ok'; realPath: string; size: number }
  | { status: 'forbidden' }
  | { status: 'missing' }
> {
  if (!isInsideRoot(candidatePath, realDistRoot)) {
    return { status: 'forbidden' };
  }

  let realPath: string;
  try {
    realPath = await fs.realpath(candidatePath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return { status: 'missing' };
    }
    return { status: 'forbidden' };
  }

  if (!isInsideRoot(realPath, realDistRoot)) {
    return { status: 'forbidden' };
  }

  try {
    const stats = await fs.stat(realPath);
    if (stats.isDirectory()) {
      const indexCandidate = path.join(realPath, 'index.html');
      return resolveSafeFileInsideDist(indexCandidate, realDistRoot);
    }
    if (!stats.isFile()) {
      return { status: 'missing' };
    }
    return { status: 'ok', realPath, size: stats.size };
  } catch {
    return { status: 'missing' };
  }
}

async function serveStaticFile(
  res: ServerResponse,
  filePath: string,
  size: number,
  urlPathname: string,
  headOnly: boolean,
): Promise<void> {
  const mimeType = getMimeType(filePath);
  const isImmutableAsset = urlPathname.startsWith('/assets/');
  const cacheControl = isImmutableAsset
    ? 'public, max-age=31536000, immutable'
    : 'no-cache';

  const content = headOnly ? null : await fs.readFile(filePath);
  if (res.writableEnded) {
    return;
  }

  res.writeHead(200, {
    'Content-Type': mimeType,
    'Content-Length': size,
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
  });
  if (headOnly || !content) {
    res.end();
  } else {
    res.end(content);
  }
}

async function handleStaticRequest(
  req: IncomingMessage,
  res: ServerResponse,
  rawUrl: string,
  parsedPathname: string,
  distDir: string,
): Promise<void> {
  const method = req.method ?? 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    sendJson(
      res,
      405,
      { error: 'Method Not Allowed' },
      { allow: 'GET, HEAD' },
    );
    return;
  }

  const rawPath = extractRawRequestPath(rawUrl);
  const rawTokenError = hasUnsafePathTokens(rawPath);
  if (rawTokenError === 'nul') {
    sendJson(res, 400, { error: 'Bad Request' });
    return;
  }
  if (rawTokenError === 'traversal') {
    sendJson(res, 403, { error: 'Forbidden' });
    return;
  }

  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(parsedPathname);
  } catch {
    sendJson(res, 400, { error: 'Bad Request' });
    return;
  }

  const decodedTokenError = hasUnsafePathTokens(decodedPath);
  if (decodedTokenError === 'nul') {
    sendJson(res, 400, { error: 'Bad Request' });
    return;
  }
  if (decodedTokenError === 'traversal') {
    sendJson(res, 403, { error: 'Forbidden' });
    return;
  }

  let realDistRoot: string;
  try {
    realDistRoot = await fs.realpath(distDir);
  } catch {
    sendJson(res, 404, { error: 'Static bundle not found' });
    return;
  }

  const relativePath = decodedPath.replace(/^\/+/, '');
  const candidatePath = path.resolve(realDistRoot, relativePath);
  const resolved = await resolveSafeFileInsideDist(candidatePath, realDistRoot);

  if (resolved.status === 'forbidden') {
    sendJson(res, 403, { error: 'Forbidden' });
    return;
  }

  const headOnly = method === 'HEAD';

  if (resolved.status === 'ok') {
    await serveStaticFile(
      res,
      resolved.realPath,
      resolved.size,
      decodedPath,
      headOnly,
    );
    return;
  }

  // SPA fallback only for navigation paths without a non-HTML asset extension
  const ext = path.posix.extname(decodedPath).toLowerCase();
  const isNonHtmlAsset = ext !== '' && ext !== '.html';
  if (isNonHtmlAsset) {
    sendJson(res, 404, { error: 'Not Found' });
    return;
  }

  const spaIndexPath = path.join(realDistRoot, 'index.html');
  const spaResolved = await resolveSafeFileInsideDist(
    spaIndexPath,
    realDistRoot,
  );
  if (spaResolved.status !== 'ok') {
    sendJson(res, 404, { error: 'Not Found' });
    return;
  }

  await serveStaticFile(
    res,
    spaResolved.realPath,
    spaResolved.size,
    '/index.html',
    headOnly,
  );
}

export function createBoxingMateServer(
  options?: BoxingMateServerOptions,
): http.Server {
  const defaults = createDefaultServerConfig();
  const config: ServerConfig = {
    ...defaults,
    ...options?.config,
  };

  const generateSummary: ServerSummaryGenerator =
    options?.generateSummary ??
    createServerSummaryGenerator(config, { fetch: options?.fetch });

  const server = http.createServer((req, res) => {
    void (async () => {
      const rawUrl = req.url ?? '/';
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(rawUrl, 'http://127.0.0.1');
      } catch {
        sendJson(res, 400, { error: 'Bad Request' });
        return;
      }

      const { pathname } = parsedUrl;
      const method = req.method ?? 'GET';

      if (pathname === '/api/health') {
        if (method !== 'GET' && method !== 'HEAD') {
          sendJson(
            res,
            405,
            { error: 'Method Not Allowed' },
            { allow: 'GET, HEAD' },
          );
          return;
        }
        const address = server.address();
        const activePort =
          address && typeof address === 'object'
            ? (address as AddressInfo).port
            : config.port;
        sendJson(
          res,
          200,
          {
            ok: true,
            port: activePort,
            llm: resolveLlmStatus(config),
            tts: { configured: false, provider: 'none' },
          },
          { headOnly: method === 'HEAD' },
        );
        return;
      }

      if (pathname === '/api/summary') {
        if (method !== 'POST') {
          sendJson(
            res,
            405,
            { error: 'Method Not Allowed' },
            { allow: 'POST' },
          );
          return;
        }

        let rawBody: string;
        try {
          rawBody = await readRequestBody(req);
        } catch (err) {
          if (err instanceof PayloadTooLargeError) {
            sendJson(
              res,
              413,
              { error: err.message },
              { closeConnection: true },
            );
            return;
          }
          sendJson(res, 400, { error: 'Unable to read request body.' });
          return;
        }

        let parsedBody: unknown;
        try {
          parsedBody = JSON.parse(rawBody);
        } catch {
          sendJson(res, 400, { error: 'Invalid JSON request body.' });
          return;
        }

        const validation = validateSummaryRequest(parsedBody);
        if (!validation.ok) {
          sendJson(res, 400, { error: validation.error });
          return;
        }

        const summary: CornermanSummary = await generateSummary(
          validation.value,
        );
        sendJson(res, 200, summary);
        return;
      }

      if (pathname === '/api' || pathname.startsWith('/api/')) {
        sendJson(res, 404, { error: 'Not Found' });
        return;
      }

      await handleStaticRequest(req, res, rawUrl, pathname, config.distDir);
    })().catch(() => {
      if (!res.headersSent && !res.writableEnded) {
        sendJson(res, 500, { error: 'Internal Server Error' });
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  });

  return server;
}
