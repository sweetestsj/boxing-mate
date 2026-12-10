import { sanitizeCustomVoiceEndpoint } from './settings.js';
import {
  normalizeRoundDurationSeconds,
  type BoxingStance,
  type CornermanSummary,
  type DominantGuardDropSide,
  type FetchLike,
  type FootworkRating,
  type HeadMovementRating,
  type RoundKeyMoment,
  type RoundKeyMomentType,
  type RoundScorecard,
  type RoundTelemetry,
  type SummaryAdapter,
  type SummaryRequest,
  type VoicePersonaId,
} from './types.js';

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const MAX_SAFE_TELEMETRY_NUMBER = 1_000_000;
const KEY_MOMENT_TYPES: ReadonlySet<RoundKeyMomentType> = new Set([
  'flurry',
  'lull',
  'guard_habit',
  'strong_finish',
  'static_head',
  'footwork',
]);

interface NormalizedAnalytics {
  roundDurationSeconds: number;
  elapsedSeconds: number;
  worked: string;
  totalPunches: number;
  leftPunches: number;
  rightPunches: number;
  ppm: number;
  earlyHalfPpm: number;
  lateHalfPpm: number;
  paceDrop: number;
  guardDiscipline: number;
  guardDrops: number;
  leftGuardDrops: number;
  rightGuardDrops: number;
  lulls: number;
  longestLull: number;
  headMovementRating: HeadMovementRating;
  hasComboData: boolean;
  comboCount: number;
  longestCombo: number;
  singleShotRatio: number;
  avgComboLength: number;
  guardDropsWhilePunching: number;
  guardDropsIdle: number;
  dominantGuardDropSide: DominantGuardDropSide;
  lateRoundGuardDrops: number;
  openingPacePpm: number;
  midPacePpm: number;
  finishPacePpm: number;
  postComboHeadMovementPercent: number;
  footworkRating: FootworkRating;
  footworkTrackedPercent: number;
  stanceBalancePercent: number;
  crossedFeetCount: number;
  flatFootedCount: number;
  detectedStance: BoxingStance;
  keyMoments: RoundKeyMoment[];
}

function safeNonNegative(value: unknown, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return fallback;
  }
  return Math.min(value, MAX_SAFE_TELEMETRY_NUMBER);
}

function safeNonNegativeInt(value: unknown, fallback = 0): number {
  return Math.round(safeNonNegative(value, fallback));
}

function round1(value: unknown, fallback = 0): number {
  const safe = safeNonNegative(value, fallback);
  const scaled = safe * 10;
  return Number.isFinite(scaled) ? Math.round(scaled) / 10 : safe;
}

function safePercent(value: unknown, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(0, Math.min(100, value));
}

function safeUnitRatio(value: unknown, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(0, Math.min(1, value));
}

function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function pluralizePunches(count: number): string {
  return pluralize(count, 'punch', 'punches');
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

function deriveCombosFromEvents(telemetry: RoundTelemetry): {
  comboCount: number;
  longestCombo: number;
  singleShotRatio: number;
  avgComboLength: number;
} {
  const events = Array.isArray(telemetry.punchEvents) ? telemetry.punchEvents : [];
  if (events.length === 0) {
    return {
      comboCount: 0,
      longestCombo: 0,
      singleShotRatio: 0,
      avgComboLength: 0,
    };
  }
  const sorted = events
    .filter(
      (e) =>
        e &&
        typeof e.timestampMs === 'number' &&
        Number.isFinite(e.timestampMs) &&
        e.timestampMs >= 0,
    )
    .map((e) => e.timestampMs)
    .sort((a, b) => a - b);

  if (sorted.length === 0) {
    return {
      comboCount: 0,
      longestCombo: 0,
      singleShotRatio: 0,
      avgComboLength: 0,
    };
  }

  let comboCount = 0;
  let longestCombo = 1;
  let singleShotCount = 0;
  let comboPunches = 0;
  let run = 1;

  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i] - sorted[i - 1] <= 900) {
      run += 1;
    } else {
      if (run >= 2) {
        comboCount += 1;
        comboPunches += run;
      } else {
        singleShotCount += 1;
      }
      longestCombo = Math.max(longestCombo, run);
      run = 1;
    }
  }
  if (run >= 2) {
    comboCount += 1;
    comboPunches += run;
  } else {
    singleShotCount += 1;
  }
  longestCombo = Math.max(longestCombo, run);

  return {
    comboCount,
    longestCombo,
    singleShotRatio: Math.round((singleShotCount / sorted.length) * 1000) / 1000,
    avgComboLength:
      comboCount > 0 ? Math.round((comboPunches / comboCount) * 10) / 10 : 0,
  };
}

function sanitizeKeyMoments(raw: unknown): RoundKeyMoment[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const valid: RoundKeyMoment[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      continue;
    }
    const rec = item as Partial<RoundKeyMoment>;
    if (
      typeof rec.timestampSec !== 'number' ||
      !Number.isFinite(rec.timestampSec) ||
      rec.timestampSec < 0 ||
      typeof rec.type !== 'string' ||
      !KEY_MOMENT_TYPES.has(rec.type as RoundKeyMomentType) ||
      typeof rec.detail !== 'string' ||
      rec.detail.trim() === '' ||
      CONTROL_CHAR_RE.test(rec.detail)
    ) {
      continue;
    }
    valid.push({
      timestampSec: round1(rec.timestampSec),
      type: rec.type as RoundKeyMomentType,
      detail: rec.detail.trim().slice(0, 240),
    });
    if (valid.length >= 6) {
      break;
    }
  }
  return valid;
}

function extractAnalytics(telemetry: RoundTelemetry): NormalizedAnalytics {
  const totalPunches = safeNonNegativeInt(telemetry.totalPunches);
  const leftPunches = safeNonNegativeInt(telemetry.leftPunches);
  const rightPunches = safeNonNegativeInt(telemetry.rightPunches);
  const elapsedSeconds = round1(telemetry.elapsedSeconds);
  const earlyHalfPpm = round1(telemetry.earlyHalfPpm);
  const lateHalfPpm = round1(telemetry.lateHalfPpm);
  const guardDiscipline =
    Math.round(safePercent(telemetry.guardDisciplinePercent, 100) * 10) / 10;
  const guardDrops = safeNonNegativeInt(telemetry.guardDropCount);
  const leftGuardDrops = safeNonNegativeInt(telemetry.leftGuardDropCount);
  const rightGuardDrops = safeNonNegativeInt(telemetry.rightGuardDropCount);
  const headMovementRating: HeadMovementRating =
    telemetry.headMovementRating === 'high' ||
    telemetry.headMovementRating === 'moderate' ||
    telemetry.headMovementRating === 'low'
      ? telemetry.headMovementRating
      : 'low';

  const punchEventsCount = Array.isArray(telemetry.punchEvents)
    ? telemetry.punchEvents.length
    : 0;
  const hasComboData =
    telemetry.comboCount !== undefined ||
    telemetry.singleShotRatio !== undefined ||
    punchEventsCount > 0;

  const derivedCombos =
    telemetry.comboCount === undefined && punchEventsCount > 0
      ? deriveCombosFromEvents(telemetry)
      : null;

  const comboCount =
    telemetry.comboCount !== undefined
      ? safeNonNegativeInt(telemetry.comboCount)
      : (derivedCombos?.comboCount ?? 0);
  const longestCombo =
    telemetry.longestCombo !== undefined
      ? safeNonNegativeInt(telemetry.longestCombo)
      : (derivedCombos?.longestCombo ?? 0);
  const singleShotRatio =
    telemetry.singleShotRatio !== undefined
      ? safeUnitRatio(telemetry.singleShotRatio)
      : (derivedCombos?.singleShotRatio ?? 0);
  const avgComboLength =
    telemetry.avgComboLength !== undefined
      ? round1(telemetry.avgComboLength)
      : (derivedCombos?.avgComboLength ?? 0);

  const guardDropsWhilePunching = safeNonNegativeInt(
    telemetry.guardDropsWhilePunching,
  );
  const guardDropsIdle =
    telemetry.guardDropsIdle !== undefined
      ? safeNonNegativeInt(telemetry.guardDropsIdle)
      : Math.max(0, guardDrops - guardDropsWhilePunching);

  const dominantGuardDropSide: DominantGuardDropSide =
    telemetry.dominantGuardDropSide === 'left' ||
    telemetry.dominantGuardDropSide === 'right' ||
    telemetry.dominantGuardDropSide === 'both' ||
    telemetry.dominantGuardDropSide === 'none'
      ? telemetry.dominantGuardDropSide
      : leftGuardDrops === 0 && rightGuardDrops === 0
        ? 'none'
        : leftGuardDrops > rightGuardDrops
          ? 'left'
          : rightGuardDrops > leftGuardDrops
            ? 'right'
            : 'both';

  const lateRoundGuardDrops = safeNonNegativeInt(telemetry.lateRoundGuardDrops);
  const openingPacePpm =
    telemetry.openingPacePpm !== undefined
      ? round1(telemetry.openingPacePpm)
      : earlyHalfPpm;
  const finishPacePpm =
    telemetry.finishPacePpm !== undefined
      ? round1(telemetry.finishPacePpm)
      : lateHalfPpm;
  const midPacePpm =
    telemetry.midPacePpm !== undefined
      ? round1(telemetry.midPacePpm)
      : round1((earlyHalfPpm + lateHalfPpm) / 2);

  const fallbackHeadPct =
    totalPunches === 0
      ? 0
      : headMovementRating === 'high'
        ? 75
        : headMovementRating === 'moderate'
          ? 45
          : 15;
  const postComboHeadMovementPercent =
    telemetry.postComboHeadMovementPercent !== undefined
      ? round1(safePercent(telemetry.postComboHeadMovementPercent))
      : fallbackHeadPct;

  const footworkRating: FootworkRating =
    telemetry.footworkRating === 'flat' ||
    telemetry.footworkRating === 'active' ||
    telemetry.footworkRating === 'sharp' ||
    telemetry.footworkRating === 'untracked'
      ? telemetry.footworkRating
      : 'untracked';
  const isFootworkTracked = footworkRating !== 'untracked';
  const footworkTrackedPercent = isFootworkTracked
    ? telemetry.footworkTrackedPercent !== undefined
      ? round1(safePercent(telemetry.footworkTrackedPercent, 100))
      : 100
    : 0;
  const stanceBalancePercent = isFootworkTracked
    ? telemetry.stanceBalancePercent !== undefined
      ? round1(safePercent(telemetry.stanceBalancePercent, 100))
      : 100
    : 100;
  const crossedFeetCount = isFootworkTracked
    ? safeNonNegativeInt(telemetry.crossedFeetCount)
    : 0;
  const flatFootedCount = isFootworkTracked
    ? safeNonNegativeInt(telemetry.flatFootedCount)
    : 0;
  const detectedStance: BoxingStance = isFootworkTracked
    ? telemetry.detectedStance === 'orthodox' ||
      telemetry.detectedStance === 'southpaw' ||
      telemetry.detectedStance === 'switch' ||
      telemetry.detectedStance === 'unknown'
      ? telemetry.detectedStance
      : 'unknown'
    : 'unknown';
  const sanitizedKeyMoments = sanitizeKeyMoments(telemetry.keyMoments);
  const keyMoments = isFootworkTracked
    ? sanitizedKeyMoments
    : sanitizedKeyMoments.filter((m) => m.type !== 'footwork');

  return {
    roundDurationSeconds: normalizeRoundDurationSeconds(
      telemetry.roundDurationSeconds,
      180,
    ),
    elapsedSeconds,
    worked: formatWorkedTime(elapsedSeconds),
    totalPunches,
    leftPunches,
    rightPunches,
    ppm: round1(telemetry.punchesPerMinute),
    earlyHalfPpm,
    lateHalfPpm,
    paceDrop: round1(telemetry.paceDropOffPercent),
    guardDiscipline,
    guardDrops,
    leftGuardDrops,
    rightGuardDrops,
    lulls: safeNonNegativeInt(telemetry.lullCount),
    longestLull: round1(telemetry.longestLullSeconds),
    headMovementRating,
    hasComboData,
    comboCount,
    longestCombo,
    singleShotRatio,
    avgComboLength,
    guardDropsWhilePunching,
    guardDropsIdle,
    dominantGuardDropSide,
    lateRoundGuardDrops,
    openingPacePpm,
    midPacePpm,
    finishPacePpm,
    postComboHeadMovementPercent,
    footworkRating,
    footworkTrackedPercent,
    stanceBalancePercent,
    crossedFeetCount,
    flatFootedCount,
    detectedStance,
    keyMoments,
  };
}

function computeGrade(a: NormalizedAnalytics): string {
  let score = 70;

  if (a.ppm >= 55) {
    score += 12;
  } else if (a.ppm >= 35) {
    score += 7;
  } else if (a.totalPunches === 0) {
    score -= 20;
  } else if (a.ppm < 20) {
    score -= 8;
  }

  if (a.guardDiscipline >= 92) {
    score += 10;
  } else if (a.guardDiscipline >= 80) {
    score += 4;
  } else if (a.guardDiscipline < 65) {
    score -= 12;
  }

  if (a.headMovementRating === 'high') {
    score += 8;
  } else if (a.headMovementRating === 'moderate') {
    score += 4;
  } else {
    score -= 6;
  }

  if (a.hasComboData) {
    if (a.comboCount >= 4 && a.singleShotRatio <= 0.45) {
      score += 3;
    } else if (a.totalPunches >= 8 && a.singleShotRatio >= 0.85) {
      score -= 4;
    }
  }

  if (a.guardDropsWhilePunching >= 3) {
    score -= 4;
  }

  if (a.footworkRating !== 'untracked') {
    if (a.footworkRating === 'sharp' && a.stanceBalancePercent >= 90) {
      score += 4;
    } else if (a.footworkRating === 'flat') {
      score -= 4;
    }
    if (a.crossedFeetCount >= 3 || a.stanceBalancePercent < 75) {
      score -= 4;
    }
  }

  if (a.paceDrop >= 30) {
    score -= 8;
  }
  score -= Math.min(12, a.lulls * 4);

  if (score >= 92) return 'A';
  if (score >= 86) return 'B+';
  if (score >= 78) return 'B';
  if (score >= 70) return 'C+';
  if (score >= 60) return 'C';
  return 'D';
}

function buildScorecard(
  telemetry: RoundTelemetry,
  a: NormalizedAnalytics = extractAnalytics(telemetry),
): RoundScorecard {
  return {
    roundDurationSeconds: a.roundDurationSeconds,
    elapsedSeconds: a.elapsedSeconds,
    totalPunches: a.totalPunches,
    leftPunches: a.leftPunches,
    rightPunches: a.rightPunches,
    punchesPerMinute: a.ppm,
    guardDisciplinePercent: a.guardDiscipline,
    paceDropOffPercent: a.paceDrop,
    guardDrops: a.guardDrops,
    lulls: a.lulls,
    headMovement: a.headMovementRating,
    footworkRating: a.footworkRating,
    stanceBalancePercent: a.stanceBalancePercent,
    detectedStance: a.detectedStance,
    grade: computeGrade(a),
  };
}

function formatGuardSideLabel(side: DominantGuardDropSide): string {
  if (side === 'left') return 'left';
  if (side === 'right') return 'right';
  return 'lead and rear';
}

function resolvePunchingDropAttribution(a: NormalizedAnalytics): {
  side: 'left' | 'right' | 'ambiguous';
  count: number;
} {
  const count = a.guardDropsWhilePunching;
  if (count <= 0) {
    return { side: 'ambiguous', count: 0 };
  }

  // 1. Only one hand experienced any guard drops -> all punching drops belong to that hand.
  if (a.leftGuardDrops > 0 && a.rightGuardDrops === 0) {
    return { side: 'left', count: Math.min(count, a.leftGuardDrops) };
  }
  if (a.rightGuardDrops > 0 && a.leftGuardDrops === 0) {
    return { side: 'right', count: Math.min(count, a.rightGuardDrops) };
  }

  // 2. Explicit punching-drop keyMoment from analyzer timeline.
  const punchingMoment = a.keyMoments.find(
    (m) => m.type === 'guard_habit' && m.detail.includes('while throwing'),
  );
  if (punchingMoment) {
    const lower = punchingMoment.detail.toLowerCase();
    if (lower.startsWith('right hand dropped while throwing left')) {
      return {
        side: 'right',
        count: Math.min(count, Math.max(1, a.rightGuardDrops)),
      };
    }
    if (lower.startsWith('left hand dropped while throwing right')) {
      return {
        side: 'left',
        count: Math.min(count, Math.max(1, a.leftGuardDrops)),
      };
    }
  }

  // 3. Pigeonhole lower bound: only blame a side when it is mathematically guaranteed
  //    to have mid-punch drops even if all idle drops happened on that same side.
  const minRightPunching = Math.max(0, a.rightGuardDrops - a.guardDropsIdle);
  const minLeftPunching = Math.max(0, a.leftGuardDrops - a.guardDropsIdle);
  if (minRightPunching > 0 && minRightPunching > minLeftPunching) {
    return { side: 'right', count: Math.min(count, minRightPunching) };
  }
  if (minLeftPunching > 0 && minLeftPunching > minRightPunching) {
    return { side: 'left', count: Math.min(count, minLeftPunching) };
  }

  // 4. Ambiguous across both hands when idle drops exist -> never blame an idle-heavy hand.
  return { side: 'ambiguous', count };
}

function buildStrengths(a: NormalizedAnalytics): string[] {
  const strengths: string[] = [];

  if (a.guardDiscipline >= 85 && a.guardDrops === 0) {
    strengths.push(
      `Locked-in ${Math.round(a.guardDiscipline)}% guard discipline with zero chin-line drops.`,
    );
  } else if (a.guardDiscipline >= 85) {
    strengths.push(
      `Held ${Math.round(a.guardDiscipline)}% guard discipline across ${a.worked} (${a.guardDrops} brief ${a.guardDrops === 1 ? 'dip' : 'dips'}).`,
    );
  }

  if (a.comboCount >= 2) {
    strengths.push(
      `Fired ${a.comboCount} combinations peaking at a ${a.longestCombo}-punch flurry (avg ${a.avgComboLength} punches at ${Math.round(a.ppm)} PPM).`,
    );
  } else if (a.totalPunches > 0 && a.ppm >= 40) {
    strengths.push(
      `High work rate averaging ${Math.round(a.ppm)} PPM (${a.leftPunches}L / ${a.rightPunches}R over ${a.worked}).`,
    );
  }

  if (
    a.footworkRating !== 'untracked' &&
    (a.footworkRating === 'sharp' ||
      (a.footworkRating === 'active' &&
        a.stanceBalancePercent >= 90 &&
        a.crossedFeetCount === 0))
  ) {
    const stancePrefix =
      a.detectedStance !== 'unknown' ? `${a.detectedStance} ` : '';
    if (a.crossedFeetCount === 0) {
      strengths.push(
        `${a.footworkRating === 'sharp' ? 'Sharp' : 'Active'} ${stancePrefix}footwork holding ${Math.round(a.stanceBalancePercent)}% stance balance with zero foot-crossing.`,
      );
    } else {
      strengths.push(
        `Sharp ${stancePrefix}footwork and ring mobility holding ${Math.round(a.stanceBalancePercent)}% stance balance.`,
      );
    }
  }

  if (
    a.totalPunches >= 6 &&
    a.finishPacePpm >= a.openingPacePpm * 1.15 &&
    a.finishPacePpm >= 20
  ) {
    strengths.push(
      `Closed strong at ${Math.round(a.finishPacePpm)} PPM in the final third (up from ${Math.round(a.openingPacePpm)} PPM opening).`,
    );
  } else if (a.totalPunches >= 10 && a.paceDrop <= 15) {
    strengths.push(
      `Consistent three-phase output (${Math.round(a.openingPacePpm)}/${Math.round(a.midPacePpm)}/${Math.round(a.finishPacePpm)} PPM) with only ${Math.round(a.paceDrop)}% drop-off.`,
    );
  }

  if (a.totalPunches >= 4 && a.postComboHeadMovementPercent >= 60) {
    strengths.push(
      `Cleared the center line after ${Math.round(a.postComboHeadMovementPercent)}% of punch exchanges.`,
    );
  } else if (a.headMovementRating !== 'low') {
    strengths.push(
      `${a.headMovementRating === 'high' ? 'Active' : 'Consistent'} head movement off the center line.`,
    );
  }

  if (strengths.length === 0) {
    strengths.push(
      a.totalPunches > 0
        ? `Worked ${a.worked} throwing ${pluralizePunches(a.totalPunches)} (${a.leftPunches}L / ${a.rightPunches}R at ${Math.round(a.ppm)} PPM).`
        : `Completed ${a.worked} of ring positioning with ${Math.round(a.guardDiscipline)}% guard height.`,
    );
  }

  return strengths.slice(0, 3);
}

function buildImprovements(a: NormalizedAnalytics): string[] {
  const focuses: string[] = [];
  const punchingDrop = resolvePunchingDropAttribution(a);

  if (a.guardDropsWhilePunching > 0) {
    if (punchingDrop.side === 'right') {
      focuses.push(
        `Your right hand dropped ${pluralize(punchingDrop.count, 'time')} while throwing your jab—a counter hook will catch you there; glue your right glove to your cheekbone on every jab.`,
      );
    } else if (punchingDrop.side === 'left') {
      focuses.push(
        `Your left hand dropped ${pluralize(punchingDrop.count, 'time')} while throwing your cross—a counter right hook will find your chin; pull your lead hand to your cheek on every cross.`,
      );
    } else {
      focuses.push(
        `Your non-punching hand dropped ${pluralize(punchingDrop.count, 'time')} mid-punch—a check hook catches that opening; anchor your idle glove to your cheekbone.`,
      );
    }
  } else if (
    a.lateRoundGuardDrops >= 2 ||
    (a.lateRoundGuardDrops > 0 && a.lateRoundGuardDrops >= a.guardDrops / 2)
  ) {
    focuses.push(
      `Your ${formatGuardSideLabel(a.dominantGuardDropSide)} guard slipped ${pluralize(a.lateRoundGuardDrops, 'time')} in the final third when fatigue hit—drill 30-second high-guard intervals at round end.`,
    );
  } else if (a.guardDrops > 0 || a.guardDiscipline < 85) {
    focuses.push(
      `Your ${formatGuardSideLabel(a.dominantGuardDropSide)} hand drifted low ${pluralize(a.guardDrops, 'time')} (${Math.round(a.guardDiscipline)}% guard)—leaving your chin open to counters; snap every punch back to cheek height.`,
    );
  }

  if (
    a.hasComboData &&
    a.totalPunches >= 5 &&
    (a.singleShotRatio >= 0.65 || a.comboCount === 0)
  ) {
    if (a.singleShotRatio >= 0.65) {
      const pct = Math.round(a.singleShotRatio * 100);
      focuses.push(
        `${pct}% of your ${a.totalPunches} punches were single shots—chain your jab into a 1-2-3 instead of resetting after one punch.`,
      );
    } else if (a.comboCount === 0) {
      focuses.push(
        `Zero multi-punch combinations recorded across ${pluralizePunches(a.totalPunches)}—chain your jab into a 1-2 or 1-2-3 instead of resetting after one shot.`,
      );
    }
  }

  if (a.footworkRating !== 'untracked') {
    if (a.crossedFeetCount > 0 || a.stanceBalancePercent < 85) {
      focuses.push(
        `You crossed or narrowed your base ${pluralize(Math.max(1, a.crossedFeetCount), 'time')} (${Math.round(a.stanceBalancePercent)}% stance balance)—step lead foot first, never bring your ankles together.`,
      );
    } else if (a.footworkRating === 'flat' || a.flatFootedCount > 0) {
      focuses.push(
        `Your feet got flat-footed${a.flatFootedCount > 0 ? ` (${pluralize(a.flatFootedCount, 'stretch')})` : ''}—stay on the balls of your feet and pivot off your lead foot after combos.`,
      );
    }
  }

  if (
    a.openingPacePpm > 0 &&
    a.midPacePpm > 0 &&
    a.midPacePpm < a.openingPacePpm * 0.6 &&
    a.finishPacePpm >= a.midPacePpm * 1.15
  ) {
    focuses.push(
      `Mid-round fade down to ${Math.round(a.midPacePpm)} PPM (from ${Math.round(a.openingPacePpm)} opening)—throw double jabs through the middle third to bridge your tempo.`,
    );
  } else if (a.paceDrop >= 25) {
    focuses.push(
      `Output dropped ${Math.round(a.paceDrop)}% (${Math.round(a.earlyHalfPpm)} to ${Math.round(a.lateHalfPpm)} PPM)—pace your opening burst so you finish the final third above ${Math.round(a.earlyHalfPpm)} PPM.`,
    );
  } else if (
    a.totalPunches >= 4 &&
    a.openingPacePpm > 0 &&
    a.finishPacePpm > a.openingPacePpm * 1.5 &&
    a.openingPacePpm < 20
  ) {
    focuses.push(
      `Cold ${Math.round(a.openingPacePpm)} PPM start before surging to ${Math.round(a.finishPacePpm)} PPM—establish range with a sharp 1-2 inside the first 10 seconds.`,
    );
  }

  if (a.totalPunches > 0 && a.postComboHeadMovementPercent < 40) {
    focuses.push(
      `Your head froze on the center line after ${Math.round(100 - a.postComboHeadMovementPercent)}% of exchanges—exit every 2-3 punch combo with an immediate slip or roll.`,
    );
  } else if (a.headMovementRating === 'low') {
    focuses.push(
      'Your head stayed static on the center line—slip off the line or roll under after every combination.',
    );
  }

  if (a.lulls > 0 || a.totalPunches === 0) {
    const lullNote =
      a.lulls > 0
        ? `your ${Math.round(a.longestLull)}s inactivity lull`
        : 'the zero-punch start';
    focuses.push(
      `Eliminate ${lullNote} by feinting and popping a probing jab every 2–3 seconds.`,
    );
  }

  if (focuses.length === 0) {
    focuses.push(
      'Chain 3-4 punch combinations off your double jab and pivot out 45 degrees on every exit.',
    );
  }

  return focuses.slice(0, 2);
}

function buildHeadline(a: NormalizedAnalytics, grade: string): string {
  if (a.totalPunches === 0) {
    return `Zero Output (${grade}) — Establish Your Jab`;
  }
  if (a.guardDropsWhilePunching >= 2) {
    return `Guard Leak on Entries (${grade}) — ${pluralizePunches(a.totalPunches)} (${Math.round(a.guardDiscipline)}% Guard)`;
  }
  if (a.lateRoundGuardDrops >= 2) {
    return `Late-Round Guard Fade (${grade}) — ${pluralizePunches(a.totalPunches)}`;
  }
  if (a.footworkRating !== 'untracked' && a.crossedFeetCount >= 2) {
    return `Footwork Base Drift (${grade}) — ${Math.round(a.stanceBalancePercent)}% Balance`;
  }
  if (a.hasComboData && a.comboCount >= 4 && a.longestCombo >= 3) {
    return `${a.longestCombo}-Punch Flurries (${grade}) — ${pluralizePunches(a.totalPunches)} at ${Math.round(a.ppm)} PPM`;
  }
  if (a.hasComboData && a.totalPunches >= 6 && a.singleShotRatio >= 0.7) {
    return `Single-Shot Rhythm (${grade}) — ${pluralizePunches(a.totalPunches)} (${Math.round(a.singleShotRatio * 100)}% Singles)`;
  }
  if (a.finishPacePpm > a.openingPacePpm * 1.15 && a.finishPacePpm >= 25) {
    return `Strong Final Kick (${grade}) — ${pluralizePunches(a.totalPunches)} (${Math.round(a.finishPacePpm)} PPM Finish)`;
  }
  if (a.paceDrop >= 30) {
    return `Fast Start, Late Fade (${grade}) — ${pluralizePunches(a.totalPunches)} (${Math.round(a.paceDrop)}% Drop)`;
  }
  if (grade === 'A' || grade === 'B+') {
    return `Sharp Round (${grade}) — ${pluralizePunches(a.totalPunches)} at ${Math.round(a.ppm)} PPM`;
  }
  return `Round Report (${grade}) — ${pluralizePunches(a.totalPunches)} (${Math.round(a.guardDiscipline)}% Guard)`;
}

function buildSpokenScript(
  a: NormalizedAnalytics,
  persona: VoicePersonaId,
): string {
  const guardPct = Math.round(a.guardDiscipline);
  const paceDrop = Math.round(a.paceDrop);
  const singlePct = Math.round(a.singleShotRatio * 100);
  const punchingDrop = resolvePunchingDropAttribution(a);

  let outputClause: string;
  if (a.totalPunches === 0) {
    outputClause = `In ${a.worked} you landed zero punches with ${pluralize(a.lulls, 'lull')}, letting range slip away.`;
  } else if (a.hasComboData && a.comboCount >= 2) {
    outputClause = `In ${a.worked} you threw ${pluralizePunches(a.totalPunches)}, ${a.leftPunches} left and ${a.rightPunches} right, firing ${a.comboCount} combos up to ${a.longestCombo} straight.`;
  } else if (a.hasComboData && a.totalPunches >= 5 && a.singleShotRatio >= 0.65) {
    outputClause = `In ${a.worked} you threw ${pluralizePunches(a.totalPunches)}, ${a.leftPunches} left and ${a.rightPunches} right, with ${singlePct} percent single shots.`;
  } else {
    outputClause = `In ${a.worked} you threw ${pluralizePunches(a.totalPunches)}, ${a.leftPunches} left and ${a.rightPunches} right, holding ${Math.round(a.ppm)} a minute.`;
  }

  let guardClause: string;
  if (a.guardDropsWhilePunching > 0 && punchingDrop.side === 'right') {
    guardClause = `Your right hand dropped ${pluralize(punchingDrop.count, 'time')} on your jab—a counter hook catches you there.`;
  } else if (a.guardDropsWhilePunching > 0 && punchingDrop.side === 'left') {
    guardClause = `Your left hand dropped ${pluralize(punchingDrop.count, 'time')} on your cross—watch the counter right.`;
  } else if (a.guardDropsWhilePunching > 0) {
    guardClause = `Your free hand dropped ${pluralize(punchingDrop.count, 'time')} mid-punch, leaving your chin exposed.`;
  } else if (a.lateRoundGuardDrops >= 2) {
    guardClause = `Fatigue dropped your guard ${pluralize(a.lateRoundGuardDrops, 'time')} in the final third at ${guardPct} percent.`;
  } else if (a.guardDrops > 0 || guardPct < 85) {
    const sideWord =
      a.dominantGuardDropSide === 'left'
        ? 'left'
        : a.dominantGuardDropSide === 'right'
          ? 'right'
          : 'chin-line';
    guardClause = `Guard held ${guardPct} percent with ${a.guardDrops} ${sideWord} ${a.guardDrops === 1 ? 'drop' : 'drops'}.`;
  } else {
    guardClause = `Guard stayed locked at ${guardPct} percent.`;
  }

  const stanceWord =
    a.detectedStance !== 'unknown' ? `${a.detectedStance} ` : '';
  const hasFootworkCrossIssue =
    a.footworkRating !== 'untracked' &&
    (a.crossedFeetCount > 0 || a.stanceBalancePercent < 85);
  const hasFootworkFlatIssue =
    a.footworkRating !== 'untracked' &&
    (a.footworkRating === 'flat' || a.flatFootedCount > 0);

  let secondClause: string;
  if (a.totalPunches > 0 && a.postComboHeadMovementPercent < 40) {
    secondClause = 'Your head froze on the center line after punching.';
  } else if (hasFootworkCrossIssue) {
    secondClause = `You crossed your feet ${pluralize(Math.max(1, a.crossedFeetCount), 'time')} at ${Math.round(a.stanceBalancePercent)} percent balance.`;
  } else if (paceDrop >= 25) {
    secondClause = `Pace fell ${paceDrop} percent from ${Math.round(a.earlyHalfPpm)} to ${Math.round(a.lateHalfPpm)} a minute.`;
  } else if (hasFootworkFlatIssue) {
    secondClause = 'Your feet stayed flat instead of cutting angles.';
  } else if (a.totalPunches >= 6 && a.finishPacePpm > a.openingPacePpm * 1.15) {
    secondClause = `Strong ${Math.round(a.finishPacePpm)} PPM finish after a ${Math.round(a.openingPacePpm)} opening.`;
  } else if (a.lulls > 0) {
    secondClause = `You stalled into a ${Math.round(a.longestLull)}-second lull.`;
  } else if (a.footworkRating === 'sharp' && a.stanceBalancePercent >= 90) {
    secondClause = `Sharp ${stanceWord}footwork held ${Math.round(a.stanceBalancePercent)} percent balance.`;
  } else if (a.totalPunches === 0) {
    secondClause = `Head movement stayed ${a.headMovementRating} on the center line.`;
  } else {
    secondClause = `Head movement stayed ${a.headMovementRating} with clean exits.`;
  }

  let drillClause: string;
  if (a.guardDropsWhilePunching > 0) {
    const hand =
      punchingDrop.side === 'right'
        ? 'right'
        : punchingDrop.side === 'left'
          ? 'left'
          : 'non-punching';
    drillClause = `glue your ${hand} glove to your cheekbone on every punch`;
  } else if (a.guardDrops > 0 || guardPct < 85) {
    drillClause = 'snap every punch straight back to chin height';
  } else if (hasFootworkCrossIssue) {
    drillClause = 'step lead foot first, never bring your ankles together';
  } else if (a.hasComboData && a.totalPunches >= 5 && a.singleShotRatio >= 0.65) {
    drillClause = 'chain your jab into a 1-2-3 instead of resetting';
  } else if (hasFootworkFlatIssue) {
    drillClause = 'stay on the balls of your feet and pivot off your lead foot after combos';
  } else if (a.totalPunches > 0 && a.postComboHeadMovementPercent < 40) {
    drillClause = 'exit every combo with a sharp slip or roll';
  } else if (paceDrop >= 25) {
    drillClause = 'keep double jabs snapping in the final minute';
  } else if (a.lulls > 0 || a.totalPunches === 0) {
    drillClause = 'touch with a probe jab every two seconds and step off an angle';
  } else {
    drillClause = 'double up your jab into three-punch flurries and pivot off';
  }

  if (persona === 'old_school_cornerman') {
    return (
      `Time, kid! ${outputClause} ${guardClause} ${secondClause} ` +
      `Next round, ${drillClause}. Water up, stay mean.`
    );
  }

  if (persona === 'calm_technician') {
    return (
      `Round audit at ${a.worked}. ${outputClause} ${guardClause} ${secondClause} ` +
      `Next-round protocol: ${drillClause}.`
    );
  }

  if (persona === 'default_female') {
    return (
      `Viper check! ${outputClause} ${guardClause} ${secondClause} ` +
      `Next round, ${drillClause}. Strike sharp.`
    );
  }

  if (persona === 'drill_sergeant') {
    return (
      `On the line! ${outputClause} ${guardClause} ${secondClause} ` +
      `Next round, ${drillClause}. Move with purpose!`
    );
  }

  if (persona === 'zen_counterpuncher') {
    return (
      `Breathe and reset. ${outputClause} ${guardClause} ${secondClause} ` +
      `Next round, ${drillClause}. Stay loose.`
    );
  }

  if (persona === 'custom') {
    return (
      `Corner report at ${a.worked}. ${outputClause} ${guardClause} ${secondClause} ` +
      `Next round, ${drillClause}. Stay sharp.`
    );
  }

  return (
    `Eyes on me, champ! ${outputClause} ${guardClause} ${secondClause} ` +
    `Next round, ${drillClause}. Take the fight.`
  );
}

/**
 * Offline, deterministic Loop-2 summary adapter generating a 15–25s (~45–70 word)
 * fight-specific cornerman breakdown and structured scorecard directly from `RoundTelemetry`.
 */
export class DeterministicSummaryAdapter implements SummaryAdapter {
  readonly id = 'deterministic';

  async generateSummary(request: SummaryRequest): Promise<CornermanSummary> {
    const { telemetry, persona } = request;
    const analytics = extractAnalytics(telemetry);
    const scorecard = buildScorecard(telemetry, analytics);
    const strengths = buildStrengths(analytics);
    const improvements = buildImprovements(analytics);
    const headline = buildHeadline(analytics, scorecard.grade ?? 'B');
    const spokenText = buildSpokenScript(analytics, persona);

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
