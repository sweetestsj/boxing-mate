import fs from 'node:fs/promises';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import {
  MAX_ROUND_DURATION_SECONDS,
  MIN_ROUND_DURATION_SECONDS,
  VOICE_PERSONA_IDS,
  type BoxingStance,
  type CoachingCue,
  type CornermanSummary,
  type CueCategory,
  type CuePriority,
  type DominantGuardDropSide,
  type FetchLike,
  type FootworkRating,
  type GuardDropEvent,
  type HeadMovementRating,
  type PunchEvent,
  type PunchSide,
  type RoundDurationSeconds,
  type RoundKeyMoment,
  type RoundKeyMomentType,
  type RoundTelemetry,
  type SummaryRequest,
  type VoicePersonaId,
} from '../src/core/types.js';
import {
  PinRateLimiter,
  getClientIp,
  readPinHeader,
  verifyPinConstantTime,
} from './auth.js';
import {
  createDefaultServerConfig,
  isUsableApiKey,
  normalizeServerBasePath,
  resolveLlmStatus,
  resolveTtsStatus,
  resolveVoiceCloningStatus,
  sanitizeAccessPin,
  sanitizeLocalTtsUrl,
  type ServerConfig,
} from './config.js';
import {
  createServerSummaryGenerator,
  type ServerSummaryGenerator,
} from './llmSummary.js';
import {
  TtsAudioCache,
  TtsTimeoutError,
  TtsUnconfiguredError,
  TtsUpstreamError,
  prewarmVoiceProfile,
  synthesizeServerSpeech,
  type TtsFetchLike,
  type TtsSynthesisResult,
  type TtsSynthesizeInput,
} from './tts.js';
import {
  VoiceProfileLimitError,
  VoiceProfileNotFoundError,
  VoiceProfileStore,
  VoiceProfileStoreError,
  isValidVoiceProfileId,
  validateCreateVoiceProfilePayload,
} from './voiceProfiles.js';

export const MAX_SUMMARY_BODY_BYTES = 64 * 1024;
export const MAX_TTS_BODY_BYTES = 16 * 1024;
export const MAX_AUTH_BODY_BYTES = 4 * 1024;
export const MAX_VOICE_UPLOAD_BODY_BYTES = 14 * 1024 * 1024 + 64 * 1024;
export const MAX_TTS_TEXT_LENGTH = 1200;

export interface BoxingMateServerOptions {
  config?: Partial<ServerConfig>;
  fetch?: FetchLike;
  ttsFetch?: TtsFetchLike;
  ttsCache?: TtsAudioCache;
  pinRateLimiter?: PinRateLimiter;
  voiceProfiles?: VoiceProfileStore;
  generateSummary?: ServerSummaryGenerator;
  synthesizeSpeech?: (input: TtsSynthesizeInput) => Promise<TtsSynthesisResult>;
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

const PUNCH_SIDES: ReadonlySet<PunchSide> = new Set(['left', 'right']);
const GUARD_DROP_SIDES: ReadonlySet<string> = new Set(['left', 'right', 'both']);
const DOMINANT_GUARD_DROP_SIDES: ReadonlySet<DominantGuardDropSide> = new Set([
  'left',
  'right',
  'both',
  'none',
]);
const KEY_MOMENT_TYPES: ReadonlySet<RoundKeyMomentType> = new Set([
  'flurry',
  'lull',
  'guard_habit',
  'strong_finish',
  'static_head',
  'footwork',
]);
const FOOTWORK_RATINGS: ReadonlySet<FootworkRating> = new Set([
  'untracked',
  'flat',
  'active',
  'sharp',
]);
const BOXING_STANCES: ReadonlySet<BoxingStance> = new Set([
  'orthodox',
  'southpaw',
  'switch',
  'unknown',
]);
const CUE_CATEGORIES: ReadonlySet<CueCategory> = new Set([
  'pacing',
  'guard',
  'footwork',
  'lull',
  'head_movement',
  'positive',
]);
const CUE_PRIORITIES: ReadonlySet<CuePriority> = new Set([
  'low',
  'medium',
  'high',
  'critical',
]);

const MAX_EVENT_ITEMS = 5000;
const MAX_KEY_MOMENTS = 6;
const MAX_KEY_MOMENT_DETAIL_LENGTH = 300;
const MAX_TIMESTAMP_MS = 1e15;
const MAX_ELAPSED_SECONDS = 86_400;
const MAX_COUNT = 100_000;
const MAX_PPM = 10_000;
const MAX_VARIANCE = 1000;
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;

class PayloadTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`Request body exceeds ${maxBytes} bytes`);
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

function isFiniteInRange(
  value: unknown,
  minValue: number,
  maxValue: number,
): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= minValue &&
    value <= maxValue
  );
}

function readOptionalNumberInRange(
  record: Record<string, unknown>,
  key: string,
  fallback: number,
  minValue: number,
  maxValue: number,
): { ok: true; value: number } | { ok: false } {
  const raw = getOwn(record, key);
  if (raw === undefined) {
    return { ok: true, value: fallback };
  }
  if (!isFiniteInRange(raw, minValue, maxValue)) {
    return { ok: false };
  }
  return { ok: true, value: raw };
}

function readTrulyOptionalNumberInRange(
  record: Record<string, unknown>,
  key: string,
  minValue: number,
  maxValue: number,
): { ok: true; value?: number } | { ok: false } {
  const raw = getOwn(record, key);
  if (raw === undefined) {
    return { ok: true, value: undefined };
  }
  if (!isFiniteInRange(raw, minValue, maxValue)) {
    return { ok: false };
  }
  return { ok: true, value: raw };
}

function readOptionalValidatedArray<T>(
  record: Record<string, unknown>,
  key: string,
  validateItem: (item: unknown) => T | null,
  maxItems: number = MAX_EVENT_ITEMS,
): { ok: true; value: T[] } | { ok: false } {
  const raw = getOwn(record, key);
  if (raw === undefined) {
    return { ok: true, value: [] };
  }
  if (!Array.isArray(raw) || raw.length > maxItems) {
    return { ok: false };
  }
  const validated: T[] = [];
  for (const item of raw) {
    const parsed = validateItem(item);
    if (!parsed) {
      return { ok: false };
    }
    validated.push(parsed);
  }
  return { ok: true, value: validated };
}

function validatePunchEvent(item: unknown): PunchEvent | null {
  if (!isPlainRecord(item)) {
    return null;
  }
  const timestampMs = getOwn(item, 'timestampMs');
  const side = getOwn(item, 'side');
  const peakVelocity = getOwn(item, 'peakVelocity');

  if (
    !isFiniteInRange(timestampMs, 0, MAX_TIMESTAMP_MS) ||
    typeof side !== 'string' ||
    !PUNCH_SIDES.has(side as PunchSide)
  ) {
    return null;
  }
  if (
    peakVelocity !== undefined &&
    !isFiniteInRange(peakVelocity, 0, MAX_COUNT)
  ) {
    return null;
  }
  return peakVelocity !== undefined
    ? { timestampMs, side: side as PunchSide, peakVelocity }
    : { timestampMs, side: side as PunchSide };
}

function validateGuardDropEvent(item: unknown): GuardDropEvent | null {
  if (!isPlainRecord(item)) {
    return null;
  }
  const timestampMs = getOwn(item, 'timestampMs');
  const side = getOwn(item, 'side');
  const durationMs = getOwn(item, 'durationMs');
  const severity = getOwn(item, 'severity');

  if (
    !isFiniteInRange(timestampMs, 0, MAX_TIMESTAMP_MS) ||
    typeof side !== 'string' ||
    !GUARD_DROP_SIDES.has(side) ||
    !isFiniteInRange(durationMs, 0, MAX_ELAPSED_SECONDS * 1000)
  ) {
    return null;
  }
  if (severity !== undefined && !isFiniteInRange(severity, 0, 1000)) {
    return null;
  }
  return severity !== undefined
    ? {
        timestampMs,
        side: side as PunchSide,
        durationMs,
        severity,
      }
    : {
        timestampMs,
        side: side as PunchSide,
        durationMs,
      };
}

function validateCoachingCue(item: unknown): CoachingCue | null {
  if (!isPlainRecord(item)) {
    return null;
  }
  const id = getOwn(item, 'id');
  const category = getOwn(item, 'category');
  const priority = getOwn(item, 'priority');
  const text = getOwn(item, 'text');
  const timestampMs = getOwn(item, 'timestampMs');
  const issueKey = getOwn(item, 'issueKey');
  const bypassGlobalCooldown = getOwn(item, 'bypassGlobalCooldown');

  if (
    typeof id !== 'string' ||
    id.trim() === '' ||
    id.length > 200 ||
    CONTROL_CHAR_RE.test(id) ||
    typeof category !== 'string' ||
    !CUE_CATEGORIES.has(category as CueCategory) ||
    typeof priority !== 'string' ||
    !CUE_PRIORITIES.has(priority as CuePriority) ||
    typeof text !== 'string' ||
    text.trim() === '' ||
    text.length > 500 ||
    CONTROL_CHAR_RE.test(text) ||
    !isFiniteInRange(timestampMs, 0, MAX_TIMESTAMP_MS)
  ) {
    return null;
  }

  if (
    issueKey !== undefined &&
    (typeof issueKey !== 'string' ||
      issueKey.length > 200 ||
      CONTROL_CHAR_RE.test(issueKey))
  ) {
    return null;
  }

  if (
    bypassGlobalCooldown !== undefined &&
    typeof bypassGlobalCooldown !== 'boolean'
  ) {
    return null;
  }

  const cue: CoachingCue = {
    id,
    category: category as CueCategory,
    priority: priority as CuePriority,
    text,
    timestampMs,
  };
  if (issueKey !== undefined) {
    cue.issueKey = issueKey;
  }
  if (bypassGlobalCooldown !== undefined) {
    cue.bypassGlobalCooldown = bypassGlobalCooldown;
  }
  return cue;
}

function validateRoundKeyMoment(item: unknown): RoundKeyMoment | null {
  if (!isPlainRecord(item)) {
    return null;
  }
  const timestampSec = getOwn(item, 'timestampSec');
  const type = getOwn(item, 'type');
  const detail = getOwn(item, 'detail');

  if (
    !isFiniteInRange(timestampSec, 0, MAX_ELAPSED_SECONDS) ||
    typeof type !== 'string' ||
    !KEY_MOMENT_TYPES.has(type as RoundKeyMomentType) ||
    typeof detail !== 'string' ||
    detail.trim() === '' ||
    detail.length > MAX_KEY_MOMENT_DETAIL_LENGTH ||
    CONTROL_CHAR_RE.test(detail)
  ) {
    return null;
  }

  return {
    timestampSec,
    type: type as RoundKeyMomentType,
    detail: detail.trim(),
  };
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
    !Number.isInteger(roundDurationSeconds) ||
    roundDurationSeconds < MIN_ROUND_DURATION_SECONDS ||
    roundDurationSeconds > MAX_ROUND_DURATION_SECONDS
  ) {
    return {
      ok: false,
      error: `telemetry.roundDurationSeconds must be an integer between ${MIN_ROUND_DURATION_SECONDS} and ${MAX_ROUND_DURATION_SECONDS}.`,
    };
  }

  const elapsedSeconds = readOptionalNumberInRange(
    rawTelemetry,
    'elapsedSeconds',
    0,
    0,
    MAX_ELAPSED_SECONDS,
  );
  const totalPunches = readOptionalNumberInRange(
    rawTelemetry,
    'totalPunches',
    0,
    0,
    MAX_COUNT,
  );
  const leftPunches = readOptionalNumberInRange(
    rawTelemetry,
    'leftPunches',
    0,
    0,
    MAX_COUNT,
  );
  const rightPunches = readOptionalNumberInRange(
    rawTelemetry,
    'rightPunches',
    0,
    0,
    MAX_COUNT,
  );
  const punchesPerMinute = readOptionalNumberInRange(
    rawTelemetry,
    'punchesPerMinute',
    0,
    0,
    MAX_PPM,
  );
  const earlyHalfPpm = readOptionalNumberInRange(
    rawTelemetry,
    'earlyHalfPpm',
    0,
    0,
    MAX_PPM,
  );
  const lateHalfPpm = readOptionalNumberInRange(
    rawTelemetry,
    'lateHalfPpm',
    0,
    0,
    MAX_PPM,
  );
  const paceDropOffPercent = readOptionalNumberInRange(
    rawTelemetry,
    'paceDropOffPercent',
    0,
    -1000,
    1000,
  );
  const guardDisciplinePercent = readOptionalNumberInRange(
    rawTelemetry,
    'guardDisciplinePercent',
    100,
    0,
    100,
  );
  const guardDropCount = readOptionalNumberInRange(
    rawTelemetry,
    'guardDropCount',
    0,
    0,
    MAX_COUNT,
  );
  const leftGuardDropCount = readOptionalNumberInRange(
    rawTelemetry,
    'leftGuardDropCount',
    0,
    0,
    MAX_COUNT,
  );
  const rightGuardDropCount = readOptionalNumberInRange(
    rawTelemetry,
    'rightGuardDropCount',
    0,
    0,
    MAX_COUNT,
  );
  const lullCount = readOptionalNumberInRange(
    rawTelemetry,
    'lullCount',
    0,
    0,
    MAX_COUNT,
  );
  const longestLullSeconds = readOptionalNumberInRange(
    rawTelemetry,
    'longestLullSeconds',
    0,
    0,
    MAX_ELAPSED_SECONDS,
  );
  const headMovementVariance = readOptionalNumberInRange(
    rawTelemetry,
    'headMovementVariance',
    0,
    0,
    MAX_VARIANCE,
  );

  const comboCount = readTrulyOptionalNumberInRange(
    rawTelemetry,
    'comboCount',
    0,
    MAX_COUNT,
  );
  const longestCombo = readTrulyOptionalNumberInRange(
    rawTelemetry,
    'longestCombo',
    0,
    MAX_COUNT,
  );
  const singleShotRatio = readTrulyOptionalNumberInRange(
    rawTelemetry,
    'singleShotRatio',
    0,
    1,
  );
  const avgComboLength = readTrulyOptionalNumberInRange(
    rawTelemetry,
    'avgComboLength',
    0,
    MAX_COUNT,
  );
  const guardDropsWhilePunching = readTrulyOptionalNumberInRange(
    rawTelemetry,
    'guardDropsWhilePunching',
    0,
    MAX_COUNT,
  );
  const guardDropsIdle = readTrulyOptionalNumberInRange(
    rawTelemetry,
    'guardDropsIdle',
    0,
    MAX_COUNT,
  );
  const lateRoundGuardDrops = readTrulyOptionalNumberInRange(
    rawTelemetry,
    'lateRoundGuardDrops',
    0,
    MAX_COUNT,
  );
  const openingPacePpm = readTrulyOptionalNumberInRange(
    rawTelemetry,
    'openingPacePpm',
    0,
    MAX_PPM,
  );
  const midPacePpm = readTrulyOptionalNumberInRange(
    rawTelemetry,
    'midPacePpm',
    0,
    MAX_PPM,
  );
  const finishPacePpm = readTrulyOptionalNumberInRange(
    rawTelemetry,
    'finishPacePpm',
    0,
    MAX_PPM,
  );
  const postComboHeadMovementPercent = readTrulyOptionalNumberInRange(
    rawTelemetry,
    'postComboHeadMovementPercent',
    0,
    100,
  );
  const footworkTrackedPercent = readTrulyOptionalNumberInRange(
    rawTelemetry,
    'footworkTrackedPercent',
    0,
    100,
  );
  const stanceBalancePercent = readTrulyOptionalNumberInRange(
    rawTelemetry,
    'stanceBalancePercent',
    0,
    100,
  );
  const crossedFeetCount = readTrulyOptionalNumberInRange(
    rawTelemetry,
    'crossedFeetCount',
    0,
    MAX_COUNT,
  );
  const flatFootedCount = readTrulyOptionalNumberInRange(
    rawTelemetry,
    'flatFootedCount',
    0,
    MAX_COUNT,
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
    !headMovementVariance.ok ||
    !comboCount.ok ||
    !longestCombo.ok ||
    !singleShotRatio.ok ||
    !avgComboLength.ok ||
    !guardDropsWhilePunching.ok ||
    !guardDropsIdle.ok ||
    !lateRoundGuardDrops.ok ||
    !openingPacePpm.ok ||
    !midPacePpm.ok ||
    !finishPacePpm.ok ||
    !postComboHeadMovementPercent.ok ||
    !footworkTrackedPercent.ok ||
    !stanceBalancePercent.ok ||
    !crossedFeetCount.ok ||
    !flatFootedCount.ok
  ) {
    return { ok: false, error: 'Invalid or out-of-range numeric field in telemetry.' };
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

  const rawDominantGuardDropSide = getOwn(
    rawTelemetry,
    'dominantGuardDropSide',
  );
  let dominantGuardDropSide: DominantGuardDropSide | undefined;
  if (rawDominantGuardDropSide !== undefined) {
    if (
      typeof rawDominantGuardDropSide !== 'string' ||
      !DOMINANT_GUARD_DROP_SIDES.has(
        rawDominantGuardDropSide as DominantGuardDropSide,
      )
    ) {
      return { ok: false, error: 'Invalid telemetry.dominantGuardDropSide.' };
    }
    dominantGuardDropSide = rawDominantGuardDropSide as DominantGuardDropSide;
  }

  const rawFootworkRating = getOwn(rawTelemetry, 'footworkRating');
  let footworkRating: FootworkRating | undefined;
  if (rawFootworkRating !== undefined) {
    if (
      typeof rawFootworkRating !== 'string' ||
      !FOOTWORK_RATINGS.has(rawFootworkRating as FootworkRating)
    ) {
      return { ok: false, error: 'Invalid telemetry.footworkRating.' };
    }
    footworkRating = rawFootworkRating as FootworkRating;
  }

  const rawDetectedStance = getOwn(rawTelemetry, 'detectedStance');
  let detectedStance: BoxingStance | undefined;
  if (rawDetectedStance !== undefined) {
    if (
      typeof rawDetectedStance !== 'string' ||
      !BOXING_STANCES.has(rawDetectedStance as BoxingStance)
    ) {
      return { ok: false, error: 'Invalid telemetry.detectedStance.' };
    }
    detectedStance = rawDetectedStance as BoxingStance;
  }

  const punchEvents = readOptionalValidatedArray(
    rawTelemetry,
    'punchEvents',
    validatePunchEvent,
  );
  const guardDropEvents = readOptionalValidatedArray(
    rawTelemetry,
    'guardDropEvents',
    validateGuardDropEvent,
  );
  const cuesDelivered = readOptionalValidatedArray(
    rawTelemetry,
    'cuesDelivered',
    validateCoachingCue,
  );

  const hasKeyMoments = getOwn(rawTelemetry, 'keyMoments') !== undefined;
  const keyMoments = readOptionalValidatedArray(
    rawTelemetry,
    'keyMoments',
    validateRoundKeyMoment,
    MAX_KEY_MOMENTS,
  );

  if (!punchEvents.ok || !guardDropEvents.ok || !cuesDelivered.ok) {
    return { ok: false, error: 'Invalid event array in telemetry.' };
  }
  if (!keyMoments.ok) {
    return { ok: false, error: 'Invalid telemetry.keyMoments array.' };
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

  if (comboCount.value !== undefined) telemetry.comboCount = comboCount.value;
  if (longestCombo.value !== undefined) telemetry.longestCombo = longestCombo.value;
  if (singleShotRatio.value !== undefined) {
    telemetry.singleShotRatio = singleShotRatio.value;
  }
  if (avgComboLength.value !== undefined) {
    telemetry.avgComboLength = avgComboLength.value;
  }
  if (guardDropsWhilePunching.value !== undefined) {
    telemetry.guardDropsWhilePunching = guardDropsWhilePunching.value;
  }
  if (guardDropsIdle.value !== undefined) {
    telemetry.guardDropsIdle = guardDropsIdle.value;
  }
  if (dominantGuardDropSide !== undefined) {
    telemetry.dominantGuardDropSide = dominantGuardDropSide;
  }
  if (lateRoundGuardDrops.value !== undefined) {
    telemetry.lateRoundGuardDrops = lateRoundGuardDrops.value;
  }
  if (openingPacePpm.value !== undefined) {
    telemetry.openingPacePpm = openingPacePpm.value;
  }
  if (midPacePpm.value !== undefined) telemetry.midPacePpm = midPacePpm.value;
  if (finishPacePpm.value !== undefined) {
    telemetry.finishPacePpm = finishPacePpm.value;
  }
  if (postComboHeadMovementPercent.value !== undefined) {
    telemetry.postComboHeadMovementPercent = postComboHeadMovementPercent.value;
  }
  if (footworkRating !== undefined) {
    telemetry.footworkRating = footworkRating;
  }
  if (footworkTrackedPercent.value !== undefined) {
    telemetry.footworkTrackedPercent = footworkTrackedPercent.value;
  }
  if (stanceBalancePercent.value !== undefined) {
    telemetry.stanceBalancePercent = stanceBalancePercent.value;
  }
  if (crossedFeetCount.value !== undefined) {
    telemetry.crossedFeetCount = crossedFeetCount.value;
  }
  if (flatFootedCount.value !== undefined) {
    telemetry.flatFootedCount = flatFootedCount.value;
  }
  if (detectedStance !== undefined) {
    telemetry.detectedStance = detectedStance;
  }
  if (hasKeyMoments) telemetry.keyMoments = keyMoments.value;

  return {
    ok: true,
    value: {
      telemetry,
      persona: persona as VoicePersonaId,
    },
  };
}

function validateTtsRequest(
  payload: unknown,
): { ok: true; value: TtsSynthesizeInput } | { ok: false; error: string } {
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

  const rawText = getOwn(payload, 'text');
  if (typeof rawText !== 'string' || CONTROL_CHAR_RE.test(rawText)) {
    return { ok: false, error: 'Invalid or unsafe TTS text.' };
  }
  const trimmed = rawText.trim();
  if (
    trimmed === '' ||
    trimmed.length > MAX_TTS_TEXT_LENGTH ||
    rawText.length > MAX_TTS_TEXT_LENGTH * 2
  ) {
    return {
      ok: false,
      error: `TTS text must be between 1 and ${MAX_TTS_TEXT_LENGTH} characters.`,
    };
  }

  const rawVoiceProfileId = getOwn(payload, 'voiceProfileId');
  let voiceProfileId: string | undefined;
  if (rawVoiceProfileId !== undefined) {
    if (!isValidVoiceProfileId(rawVoiceProfileId)) {
      return { ok: false, error: 'Invalid voiceProfileId.' };
    }
    voiceProfileId = rawVoiceProfileId;
  }

  const value: TtsSynthesizeInput = {
    text: trimmed,
    persona: persona as VoicePersonaId,
  };
  if (voiceProfileId !== undefined) {
    value.voiceProfileId = voiceProfileId;
  }

  return {
    ok: true,
    value,
  };
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
  options?: {
    headOnly?: boolean;
    allow?: string;
    closeConnection?: boolean;
    retryAfterSeconds?: number;
  },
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
  if (options?.retryAfterSeconds !== undefined) {
    headers['Retry-After'] = String(options.retryAfterSeconds);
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

function drainOversizedRequestSafely(req: IncomingMessage): void {
  const ignoreError = (): void => {};
  req.on('error', ignoreError);
  req.resume();
  if (!req.complete) {
    const cleanupTimer = setTimeout(() => {
      if (!req.destroyed) {
        req.destroy();
      }
    }, 2000);
    cleanupTimer.unref();
    const clearCleanup = (): void => {
      clearTimeout(cleanupTimer);
      req.removeListener('error', ignoreError);
    };
    req.once('end', clearCleanup);
    req.once('close', clearCleanup);
  }
}

async function readRequestBody(
  req: IncomingMessage,
  maxBytes: number = MAX_SUMMARY_BODY_BYTES,
): Promise<string> {
  const contentLengthHeader = req.headers['content-length'];
  if (typeof contentLengthHeader === 'string') {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      drainOversizedRequestSafely(req);
      throw new PayloadTooLargeError(maxBytes);
    }
  }

  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const onData = (chunk: Buffer | string): void => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        if (!settled) {
          settled = true;
          chunks.length = 0;
          req.removeListener('data', onData);
          req.removeListener('end', onEnd);
          req.removeListener('error', onError);
          drainOversizedRequestSafely(req);
          reject(new PayloadTooLargeError(maxBytes));
        }
        return;
      }
      chunks.push(buf);
    };

    const onEnd = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    };

    const onError = (err: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      reject(err);
    };

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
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

export function stripServerBasePath(
  pathname: string,
  basePath: string,
): string {
  if (basePath === '') {
    return pathname;
  }
  if (pathname === basePath) {
    return '/';
  }
  if (pathname.startsWith(`${basePath}/`)) {
    return pathname.slice(basePath.length);
  }
  return pathname;
}

export function createBoxingMateServer(
  options?: BoxingMateServerOptions,
): http.Server {
  const defaults = createDefaultServerConfig();
  const rawBasePath = options?.config?.basePath;
  const basePath =
    rawBasePath === ''
      ? ''
      : rawBasePath !== undefined
        ? normalizeServerBasePath(rawBasePath)
        : defaults.basePath;

  const accessPin =
    options?.config?.accessPin !== undefined
      ? sanitizeAccessPin(options.config.accessPin)
      : defaults.accessPin;
  const localVoiceCloneUrl =
    options?.config?.localVoiceCloneUrl !== undefined
      ? (() => {
          const sanitized = sanitizeLocalTtsUrl(
            options.config.localVoiceCloneUrl,
          );
          return sanitized === '' ? null : sanitized;
        })()
      : defaults.localVoiceCloneUrl;
  const localVoiceCloneApiKey =
    options?.config?.localVoiceCloneApiKey !== undefined
      ? isUsableApiKey(options.config.localVoiceCloneApiKey)
        ? options.config.localVoiceCloneApiKey.trim()
        : null
      : defaults.localVoiceCloneApiKey;
  const dataDir =
    options?.config?.dataDir !== undefined
      ? path.resolve(options.config.dataDir)
      : defaults.dataDir;

  const config: ServerConfig = {
    ...defaults,
    ...options?.config,
    basePath,
    accessPin,
    dataDir,
    localVoiceCloneUrl,
    localVoiceCloneApiKey,
  };

  const generateSummary: ServerSummaryGenerator =
    options?.generateSummary ??
    createServerSummaryGenerator(config, { fetch: options?.fetch });

  const ttsCache = options?.ttsCache ?? new TtsAudioCache();
  const pinRateLimiter = options?.pinRateLimiter ?? new PinRateLimiter();
  const voiceProfiles =
    options?.voiceProfiles ?? new VoiceProfileStore({ dataDir: config.dataDir });

  const synthesizeSpeech =
    options?.synthesizeSpeech ??
    ((input: TtsSynthesizeInput) =>
      synthesizeServerSpeech(
        input,
        config,
        options?.ttsFetch,
        ttsCache,
        voiceProfiles,
      ));

  const requirePinAuth = (req: IncomingMessage, res: ServerResponse): boolean => {
    if (config.accessPin === null) {
      return true;
    }
    const clientIp = getClientIp(req);
    const limitStatus = pinRateLimiter.check(clientIp);
    if (!limitStatus.allowed) {
      sendJson(
        res,
        429,
        { error: 'Too many failed PIN attempts. Please try again later.' },
        { retryAfterSeconds: limitStatus.retryAfterSeconds },
      );
      return false;
    }
    const pinHeader = readPinHeader(req);
    if (
      !pinHeader.present ||
      pinHeader.duplicate ||
      !verifyPinConstantTime(config.accessPin, pinHeader.value)
    ) {
      pinRateLimiter.recordFailure(clientIp);
      sendJson(res, 401, { error: 'Invalid or missing PIN.' });
      return false;
    }
    pinRateLimiter.recordSuccess(clientIp);
    return true;
  };

  const server = http.createServer((req, res) => {
    void (async () => {
      const rawUrl = req.url ?? '/';
      if (!rawUrl.startsWith('/') || rawUrl.startsWith('//')) {
        sendJson(res, 400, { error: 'Bad Request' });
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

      let parsedUrl: URL;
      try {
        parsedUrl = new URL(rawUrl, 'http://127.0.0.1');
      } catch {
        sendJson(res, 400, { error: 'Bad Request' });
        return;
      }
      if (parsedUrl.origin !== 'http://127.0.0.1') {
        sendJson(res, 400, { error: 'Bad Request' });
        return;
      }

      let decodedRawPathname: string;
      try {
        decodedRawPathname = decodeURIComponent(parsedUrl.pathname);
      } catch {
        sendJson(res, 400, { error: 'Bad Request' });
        return;
      }
      const decodedTokenError = hasUnsafePathTokens(decodedRawPathname);
      if (decodedTokenError === 'nul') {
        sendJson(res, 400, { error: 'Bad Request' });
        return;
      }
      if (decodedTokenError === 'traversal') {
        sendJson(res, 403, { error: 'Forbidden' });
        return;
      }

      const pathname = stripServerBasePath(parsedUrl.pathname, config.basePath);
      const decodedPathname = stripServerBasePath(
        decodedRawPathname,
        config.basePath,
      );
      if (pathname.startsWith('//') || decodedPathname.startsWith('//')) {
        sendJson(res, 400, { error: 'Bad Request' });
        return;
      }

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
            basePath: config.basePath,
            llm: resolveLlmStatus(config),
            tts: resolveTtsStatus(config),
            pinRequired: config.accessPin !== null,
            voiceCloning: resolveVoiceCloningStatus(config),
          },
          { headOnly: method === 'HEAD' },
        );
        return;
      }

      if (pathname === '/api/auth/verify') {
        if (method !== 'POST') {
          sendJson(
            res,
            405,
            { error: 'Method Not Allowed' },
            { allow: 'POST' },
          );
          return;
        }
        if (config.accessPin === null) {
          sendJson(res, 200, { ok: true, pinRequired: false });
          return;
        }
        const clientIp = getClientIp(req);
        const limitStatus = pinRateLimiter.check(clientIp);
        if (!limitStatus.allowed) {
          sendJson(
            res,
            429,
            { error: 'Too many failed PIN attempts. Please try again later.' },
            { retryAfterSeconds: limitStatus.retryAfterSeconds },
          );
          return;
        }

        const headerPin = readPinHeader(req);
        if (headerPin.duplicate) {
          pinRateLimiter.recordFailure(clientIp);
          sendJson(res, 401, { error: 'Invalid or missing PIN.' });
          return;
        }
        let suppliedPin: unknown = undefined;
        if (headerPin.present) {
          suppliedPin = headerPin.value;
        } else {
          let rawBody: string;
          try {
            rawBody = await readRequestBody(req, MAX_AUTH_BODY_BYTES);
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
          if (rawBody.trim() !== '') {
            let parsedBody: unknown;
            try {
              parsedBody = JSON.parse(rawBody);
            } catch {
              sendJson(res, 400, { error: 'Invalid JSON request body.' });
              return;
            }
            if (!isPlainRecord(parsedBody)) {
              sendJson(res, 400, { error: 'Request body must be a JSON object.' });
              return;
            }
            suppliedPin = getOwn(parsedBody, 'pin');
          }
        }

        if (!verifyPinConstantTime(config.accessPin, suppliedPin)) {
          pinRateLimiter.recordFailure(clientIp);
          sendJson(res, 401, { error: 'Invalid or missing PIN.' });
          return;
        }

        pinRateLimiter.recordSuccess(clientIp);
        sendJson(res, 200, { ok: true, pinRequired: true });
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
        if (!requirePinAuth(req, res)) {
          return;
        }

        let rawBody: string;
        try {
          rawBody = await readRequestBody(req, MAX_SUMMARY_BODY_BYTES);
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

      if (pathname === '/api/tts') {
        if (method !== 'POST') {
          sendJson(
            res,
            405,
            { error: 'Method Not Allowed' },
            { allow: 'POST' },
          );
          return;
        }
        if (!requirePinAuth(req, res)) {
          return;
        }

        let rawBody: string;
        try {
          rawBody = await readRequestBody(req, MAX_TTS_BODY_BYTES);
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

        const validation = validateTtsRequest(parsedBody);
        if (!validation.ok) {
          sendJson(res, 400, { error: validation.error });
          return;
        }

        try {
          const result = await synthesizeSpeech(validation.value);
          if (res.writableEnded) {
            return;
          }
          res.writeHead(200, {
            'Content-Type': result.contentType,
            'Content-Length': result.audio.byteLength,
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            'X-TTS-Provider': result.provider,
            'X-TTS-Cache': result.cacheStatus ?? 'MISS',
          });
          res.end(result.audio);
        } catch (err) {
          if (err instanceof VoiceProfileNotFoundError) {
            sendJson(res, 404, { error: 'Voice profile not found.' });
            return;
          }
          if (err instanceof VoiceProfileStoreError) {
            sendJson(res, 500, { error: 'Internal Server Error' });
            return;
          }
          if (err instanceof TtsUnconfiguredError) {
            sendJson(res, 503, { error: err.message });
            return;
          }
          if (err instanceof TtsTimeoutError) {
            sendJson(res, 504, { error: 'TTS request timed out.' });
            return;
          }
          if (err instanceof TtsUpstreamError) {
            sendJson(res, 502, { error: 'TTS upstream synthesis failed.' });
            return;
          }
          sendJson(res, 502, { error: 'TTS upstream synthesis failed.' });
        }
        return;
      }

      if (pathname === '/api/voices') {
        if (method !== 'GET' && method !== 'POST') {
          sendJson(
            res,
            405,
            { error: 'Method Not Allowed' },
            { allow: 'GET, POST' },
          );
          return;
        }
        if (!requirePinAuth(req, res)) {
          return;
        }

        if (method === 'GET') {
          const voices = await voiceProfiles.listProfiles();
          sendJson(res, 200, { voices });
          return;
        }

        let rawBody: string;
        try {
          rawBody = await readRequestBody(req, MAX_VOICE_UPLOAD_BODY_BYTES);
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

        const validation = validateCreateVoiceProfilePayload(parsedBody);
        if (!validation.ok) {
          sendJson(res, validation.status, { error: validation.error });
          return;
        }

        try {
          const created = await voiceProfiles.createProfile(validation.value);
          sendJson(res, 201, { voice: created });
        } catch (err) {
          if (err instanceof VoiceProfileLimitError) {
            sendJson(res, 409, { error: err.message });
            return;
          }
          throw err;
        }
        return;
      }

      if (pathname.startsWith('/api/voices/')) {
        const rest = pathname.slice('/api/voices/'.length);
        const parts = rest.split('/');

        if (parts.length === 1) {
          if (method !== 'DELETE') {
            sendJson(
              res,
              405,
              { error: 'Method Not Allowed' },
              { allow: 'DELETE' },
            );
            return;
          }
          if (!requirePinAuth(req, res)) {
            return;
          }
          const profileId = parts[0];
          if (!isValidVoiceProfileId(profileId)) {
            sendJson(res, 400, { error: 'Invalid voice profile ID.' });
            return;
          }
          const deleted = await voiceProfiles.deleteProfile(profileId);
          if (!deleted) {
            sendJson(res, 404, { error: 'Voice profile not found.' });
            return;
          }
          ttsCache.deleteByPrefix(`clone:${profileId}:`);
          sendJson(res, 200, { ok: true, id: profileId });
          return;
        }

        if (parts.length === 2 && parts[1] === 'prewarm') {
          if (method !== 'POST') {
            sendJson(
              res,
              405,
              { error: 'Method Not Allowed' },
              { allow: 'POST' },
            );
            return;
          }
          if (!requirePinAuth(req, res)) {
            return;
          }
          const profileId = parts[0];
          if (!isValidVoiceProfileId(profileId)) {
            sendJson(res, 400, { error: 'Invalid voice profile ID.' });
            return;
          }
          try {
            const result = await prewarmVoiceProfile(
              profileId,
              config,
              voiceProfiles,
              options?.ttsFetch,
              ttsCache,
            );
            sendJson(res, 200, result);
          } catch (err) {
            if (err instanceof VoiceProfileNotFoundError) {
              sendJson(res, 404, { error: 'Voice profile not found.' });
              return;
            }
            if (err instanceof VoiceProfileStoreError) {
              sendJson(res, 500, { error: 'Internal Server Error' });
              return;
            }
            if (err instanceof TtsUnconfiguredError) {
              sendJson(res, 503, { error: err.message });
              return;
            }
            if (err instanceof TtsTimeoutError) {
              sendJson(res, 504, { error: 'Voice cloning request timed out.' });
              return;
            }
            if (err instanceof TtsUpstreamError) {
              sendJson(res, 502, {
                error: 'Voice cloning upstream synthesis failed.',
              });
              return;
            }
            sendJson(res, 502, {
              error: 'Voice cloning upstream synthesis failed.',
            });
          }
          return;
        }

        sendJson(res, 404, { error: 'Not Found' });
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
