import { sanitizeCustomVoiceEndpoint } from './settings.js';
import type {
  CornermanSummary,
  FetchLike,
  RoundScorecard,
  RoundTelemetry,
  SummaryAdapter,
  SummaryRequest,
  VoicePersonaId,
} from './types.js';

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const MAX_SAFE_TELEMETRY_NUMBER = 1_000_000;

function safeNonNegative(value: number, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return fallback;
  }
  return Math.min(value, MAX_SAFE_TELEMETRY_NUMBER);
}

function round1(value: number, fallback = 0): number {
  const safe = safeNonNegative(value, fallback);
  const scaled = safe * 10;
  return Number.isFinite(scaled) ? Math.round(scaled) / 10 : safe;
}

function safePercent(value: number, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(0, Math.min(100, value));
}

function pluralizePunches(count: number): string {
  return `${count} ${count === 1 ? 'punch' : 'punches'}`;
}

function formatWorkedTime(elapsedSeconds: number): string {
  const safeSeconds = Math.max(0, Math.round(safeNonNegative(elapsedSeconds)));
  const mins = Math.floor(safeSeconds / 60);
  const secs = safeSeconds % 60;
  if (mins === 0) {
    return `${secs}s`;
  }
  if (secs === 0) {
    return `${mins}m`;
  }
  return `${mins}m ${secs}s`;
}

function computeGrade(telemetry: RoundTelemetry): string {
  let score = 70;
  const totalPunches = Math.round(safeNonNegative(telemetry.totalPunches));
  const ppm = safeNonNegative(telemetry.punchesPerMinute);
  const guardDiscipline = safePercent(telemetry.guardDisciplinePercent, 100);
  const paceDrop = safeNonNegative(telemetry.paceDropOffPercent);
  const lulls = Math.round(safeNonNegative(telemetry.lullCount));

  if (ppm >= 55) {
    score += 12;
  } else if (ppm >= 35) {
    score += 7;
  } else if (totalPunches === 0) {
    score -= 20;
  } else if (ppm < 20) {
    score -= 8;
  }

  if (guardDiscipline >= 92) {
    score += 10;
  } else if (guardDiscipline >= 80) {
    score += 4;
  } else if (guardDiscipline < 65) {
    score -= 12;
  }

  if (telemetry.headMovementRating === 'high') {
    score += 8;
  } else if (telemetry.headMovementRating === 'moderate') {
    score += 4;
  } else {
    score -= 6;
  }

  if (paceDrop >= 30) {
    score -= 8;
  }
  score -= Math.min(12, lulls * 4);

  if (score >= 92) return 'A';
  if (score >= 86) return 'B+';
  if (score >= 78) return 'B';
  if (score >= 70) return 'C+';
  if (score >= 60) return 'C';
  return 'D';
}

function buildScorecard(telemetry: RoundTelemetry): RoundScorecard {
  const headMovement =
    telemetry.headMovementRating === 'high' ||
    telemetry.headMovementRating === 'moderate' ||
    telemetry.headMovementRating === 'low'
      ? telemetry.headMovementRating
      : 'low';
  return {
    roundDurationSeconds: telemetry.roundDurationSeconds,
    elapsedSeconds: round1(telemetry.elapsedSeconds),
    totalPunches: Math.round(safeNonNegative(telemetry.totalPunches)),
    leftPunches: Math.round(safeNonNegative(telemetry.leftPunches)),
    rightPunches: Math.round(safeNonNegative(telemetry.rightPunches)),
    punchesPerMinute: round1(telemetry.punchesPerMinute),
    guardDisciplinePercent:
      Math.round(safePercent(telemetry.guardDisciplinePercent, 100) * 10) / 10,
    paceDropOffPercent: round1(telemetry.paceDropOffPercent),
    guardDrops: Math.round(safeNonNegative(telemetry.guardDropCount)),
    lulls: Math.round(safeNonNegative(telemetry.lullCount)),
    headMovement,
    grade: computeGrade(telemetry),
  };
}

function buildStrengths(telemetry: RoundTelemetry): string[] {
  const strengths: string[] = [];
  const totalPunches = Math.round(safeNonNegative(telemetry.totalPunches));
  const ppm = safeNonNegative(telemetry.punchesPerMinute);
  const guardDiscipline = safePercent(telemetry.guardDisciplinePercent, 100);
  const paceDrop = safeNonNegative(telemetry.paceDropOffPercent);

  if (guardDiscipline >= 85) {
    strengths.push(
      `Strong guard discipline at ${Math.round(guardDiscipline)}% with clean chin protection.`,
    );
  }
  if (totalPunches > 0 && ppm >= 40) {
    strengths.push(
      `High work rate averaging ${Math.round(ppm)} punches per minute.`,
    );
  }
  if (paceDrop <= 15 && totalPunches >= 10) {
    strengths.push(
      `Steady pacing throughout the round with only ${Math.round(paceDrop)}% drop-off.`,
    );
  }
  if (telemetry.headMovementRating !== 'low') {
    strengths.push(
      `${telemetry.headMovementRating === 'high' ? 'Active' : 'Consistent'} head movement off the center line.`,
    );
  }

  if (strengths.length === 0) {
    strengths.push(
      totalPunches > 0
        ? `Completed ${formatWorkedTime(telemetry.elapsedSeconds)} and landed ${pluralizePunches(totalPunches)}.`
        : `Completed ${formatWorkedTime(telemetry.elapsedSeconds)} of ring time — ready to turn up the output.`,
    );
  }

  return strengths.slice(0, 3);
}

function buildImprovements(telemetry: RoundTelemetry): string[] {
  const focuses: string[] = [];
  const totalPunches = Math.round(safeNonNegative(telemetry.totalPunches));
  const guardDrops = Math.round(safeNonNegative(telemetry.guardDropCount));
  const leftGuardDrops = Math.round(safeNonNegative(telemetry.leftGuardDropCount));
  const rightGuardDrops = Math.round(safeNonNegative(telemetry.rightGuardDropCount));
  const guardDiscipline = safePercent(telemetry.guardDisciplinePercent, 100);
  const paceDrop = safeNonNegative(telemetry.paceDropOffPercent);
  const lulls = Math.round(safeNonNegative(telemetry.lullCount));

  if (guardDrops > 0 || guardDiscipline < 85) {
    const worseSide =
      leftGuardDrops > rightGuardDrops
        ? 'left'
        : rightGuardDrops > leftGuardDrops
          ? 'right'
          : 'rear and lead';
    focuses.push(
      `Snap your ${worseSide} hand back to chin height immediately after every punch.`,
    );
  }

  if (paceDrop >= 25) {
    focuses.push(
      `Manage pacing late in the round to cut the ${Math.round(paceDrop)}% output drop-off.`,
    );
  }

  if (telemetry.headMovementRating === 'low') {
    focuses.push(
      'Add slips and rolls off the center line after throwing combinations.',
    );
  }

  if (lulls > 0 || totalPunches === 0) {
    focuses.push(
      'Use active feints and single jabs to eliminate 5-second lulls.',
    );
  }

  if (focuses.length === 0) {
    focuses.push(
      'Keep chaining 3-punch combinations with sharp exits off the angle.',
    );
  }

  return focuses.slice(0, 2);
}

function buildHeadline(telemetry: RoundTelemetry, grade: string): string {
  const totalPunches = Math.round(safeNonNegative(telemetry.totalPunches));
  if (totalPunches === 0) {
    return `Round Complete (${grade}) — Find Your Rhythm`;
  }
  if (grade === 'A' || grade === 'B+') {
    return `Sharp Round (${grade}) — ${pluralizePunches(totalPunches)} Landed`;
  }
  return `Solid Effort (${grade}) — ${totalPunches} Total ${totalPunches === 1 ? 'Punch' : 'Punches'}`;
}

function buildSpokenScript(
  telemetry: RoundTelemetry,
  persona: VoicePersonaId,
  improvements: string[],
): string {
  const worked = formatWorkedTime(telemetry.elapsedSeconds);
  const totalPunches = Math.round(safeNonNegative(telemetry.totalPunches));
  const leftPunches = Math.round(safeNonNegative(telemetry.leftPunches));
  const rightPunches = Math.round(safeNonNegative(telemetry.rightPunches));
  const guardPct = Math.round(safePercent(telemetry.guardDisciplinePercent, 100));
  const paceDrop = Math.round(safeNonNegative(telemetry.paceDropOffPercent));
  const headLabel = telemetry.headMovementRating;
  const guardDrops = Math.round(safeNonNegative(telemetry.guardDropCount));
  const lulls = Math.round(safeNonNegative(telemetry.lullCount));

  const focusPhrase =
    guardDrops > 0 || guardPct < 85
      ? 'snap that guard straight back to your chin'
      : paceDrop >= 25
        ? 'keep your late-round pace steady'
        : headLabel === 'low'
          ? 'slip off the center line after punching'
          : 'keep chaining crisp combinations off the angle';

  const secondaryFocus =
    improvements.length > 1 && headLabel === 'low' && guardPct < 85
      ? ' and move your head after combos'
      : improvements.length > 1 && lulls > 0
        ? ' and cut out the mid-round lulls'
        : '';

  if (persona === 'old_school_cornerman') {
    return (
      `Time, kid! In ${worked} you threw ${pluralizePunches(totalPunches)}, ` +
      `${leftPunches} left and ${rightPunches} right. ` +
      `Guard held at ${guardPct} percent with ${paceDrop} percent pace drop-off ` +
      `and ${headLabel} head movement. Next round, ${focusPhrase}${secondaryFocus}. ` +
      `Deep breath, water up, back to work.`
    );
  }

  if (persona === 'calm_technician') {
    return (
      `Round complete at ${worked}. Output totaled ${pluralizePunches(totalPunches)} ` +
      `with ${leftPunches} left and ${rightPunches} right. ` +
      `Guard discipline scored ${guardPct} percent, pace drop-off was ${paceDrop} percent, ` +
      `and head movement rated ${headLabel}. Next round priority: ${focusPhrase}${secondaryFocus}.`
    );
  }

  return (
    `Great round! Over ${worked} you threw ${pluralizePunches(totalPunches)}, ` +
    `${leftPunches} left and ${rightPunches} right. ` +
    `Your guard discipline was ${guardPct} percent with ${paceDrop} percent pace drop-off ` +
    `and ${headLabel} head movement. Next round, ${focusPhrase}${secondaryFocus} — stay sharp!`
  );
}

/**
 * Offline, deterministic Loop-2 summary adapter generating a 15–25s (~40–65 word)
 * cornerman breakdown and structured scorecard directly from `RoundTelemetry`.
 */
export class DeterministicSummaryAdapter implements SummaryAdapter {
  readonly id = 'deterministic';

  async generateSummary(request: SummaryRequest): Promise<CornermanSummary> {
    const { telemetry, persona } = request;
    const scorecard = buildScorecard(telemetry);
    const strengths = buildStrengths(telemetry);
    const improvements = buildImprovements(telemetry);
    const headline = buildHeadline(telemetry, scorecard.grade ?? 'B');
    const spokenText = buildSpokenScript(telemetry, persona, improvements);

    return {
      headline,
      spokenText,
      strengths,
      improvements,
      scorecard,
      persona,
      source: 'deterministic',
    };
  }
}

export interface HttpLlmSummaryAdapterOptions {
  endpoint?: string;
  apiKey?: string;
  fetch?: FetchLike;
  timeoutMs?: number;
  fallbackAdapter?: SummaryAdapter;
}

const DEFAULT_LLM_TIMEOUT_MS = 6000;
const MAX_LLM_TEXT_LENGTH = 1000;

function isValidCleanText(value: unknown, maxLength: number): value is string {
  return (
    typeof value === 'string' &&
    value.trim() !== '' &&
    value.length <= maxLength &&
    !CONTROL_CHAR_RE.test(value)
  );
}

function isNonEmptyStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => isValidCleanText(item, MAX_LLM_TEXT_LENGTH))
  );
}

/**
 * Pluggable LLM/backend `SummaryAdapter` with strict schema validation and automatic
 * fallback to `DeterministicSummaryAdapter` when unconfigured, offline, timed out, or invalid.
 */
export class HttpLlmSummaryAdapter implements SummaryAdapter {
  readonly id = 'http-llm';
  private readonly endpoint: string;
  private readonly apiKey?: string;
  private readonly fetchFn?: FetchLike;
  private readonly timeoutMs: number;
  private readonly fallbackAdapter: SummaryAdapter;

  constructor(options?: HttpLlmSummaryAdapterOptions) {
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
        : DEFAULT_LLM_TIMEOUT_MS;
    this.fallbackAdapter =
      options?.fallbackAdapter ?? new DeterministicSummaryAdapter();
  }

  async generateSummary(request: SummaryRequest): Promise<CornermanSummary> {
    const hasOverride =
      typeof request.customEndpoint === 'string' &&
      request.customEndpoint.trim() !== '';
    const targetEndpoint = hasOverride
      ? sanitizeCustomVoiceEndpoint(request.customEndpoint)
      : this.endpoint;

    if (!this.fetchFn || targetEndpoint === '') {
      return this.fallbackAdapter.generateSummary(request);
    }

    const controller =
      typeof AbortController !== 'undefined' ? new AbortController() : null;
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timeoutHandle = setTimeout(() => {
        controller?.abort();
        reject(new Error(`LLM summary request timed out after ${this.timeoutMs}ms`));
      }, this.timeoutMs);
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
            telemetry: request.telemetry,
            persona: request.persona,
          }),
          signal: controller?.signal,
        }),
        timeoutPromise,
      ]);

      if (!response.ok) {
        return this.fallbackAdapter.generateSummary(request);
      }

      const payload: unknown = await Promise.race([
        response.json(),
        timeoutPromise,
      ]);
      const validated = this.validateLlmPayload(payload, request);
      if (!validated) {
        return this.fallbackAdapter.generateSummary(request);
      }
      return validated;
    } catch {
      return this.fallbackAdapter.generateSummary(request);
    } finally {
      if (timeoutHandle !== undefined) {
        clearTimeout(timeoutHandle);
      }
    }
  }

  private validateLlmPayload(
    payload: unknown,
    request: SummaryRequest,
  ): CornermanSummary | null {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      return null;
    }
    const proto = Object.getPrototypeOf(payload);
    if (proto !== Object.prototype && proto !== null) {
      return null;
    }

    const record = payload as Record<string, unknown>;
    const getOwn = (key: string): unknown =>
      Object.prototype.hasOwnProperty.call(record, key)
        ? record[key]
        : undefined;

    const headline = getOwn('headline');
    const spokenText = getOwn('spokenText');
    const strengths = getOwn('strengths');
    const improvements = getOwn('improvements');

    if (
      !isValidCleanText(headline, MAX_LLM_TEXT_LENGTH) ||
      !isValidCleanText(spokenText, MAX_LLM_TEXT_LENGTH * 2) ||
      !isNonEmptyStringArray(strengths) ||
      !isNonEmptyStringArray(improvements)
    ) {
      return null;
    }

    // Preserve authoritative telemetry metrics in scorecard so LLM responses cannot drift.
    const scorecard = buildScorecard(request.telemetry);
    const maybeScorecard = getOwn('scorecard');
    if (
      typeof maybeScorecard === 'object' &&
      maybeScorecard !== null &&
      !Array.isArray(maybeScorecard) &&
      Object.prototype.hasOwnProperty.call(maybeScorecard, 'grade')
    ) {
      const rawGrade = (maybeScorecard as Record<string, unknown>).grade;
      if (typeof rawGrade === 'string' && /^[A-F][+-]?$/.test(rawGrade.trim())) {
        scorecard.grade = rawGrade.trim();
      }
    }

    return {
      headline: headline.trim(),
      spokenText: spokenText.trim(),
      strengths: strengths.map((s) => s.trim()).slice(0, 3),
      improvements: improvements.map((s) => s.trim()).slice(0, 2),
      scorecard,
      persona: request.persona,
      source: 'llm',
    };
  }
}
