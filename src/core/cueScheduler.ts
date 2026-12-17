import {
  CUE_PRIORITY_RANK,
  type CoachingCue,
  type CueCategory,
} from './types.js';

export const DEFAULT_GLOBAL_COOLDOWN_MS = 5500;
export const DEFAULT_PER_ISSUE_COOLDOWN_MS = 12_000;
export const DEFAULT_PER_CATEGORY_COOLDOWN_MS: Readonly<
  Partial<Record<CueCategory, number>>
> = Object.freeze({
  guard: 12_000,
});

const KNOWN_CUE_CATEGORIES: readonly CueCategory[] = [
  'pacing',
  'guard',
  'footwork',
  'lull',
  'head_movement',
  'positive',
];

export const CUE_CATEGORY_RANK: Readonly<Record<CueCategory, number>> =
  Object.freeze({
    pacing: 100,
    guard: 80,
    footwork: 65,
    lull: 60,
    head_movement: 50,
    positive: 20,
  });

export interface CueSchedulerOptions {
  globalCooldownMs?: number;
  perIssueCooldownMs?: number;
  perCategoryCooldownMs?: Partial<Record<CueCategory, number>>;
}

function resolveCooldownMs(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return value;
  }
  return fallback;
}

function resolvePerCategoryCooldowns(
  raw: unknown,
): Map<CueCategory, number> {
  const resolved = new Map<CueCategory, number>();
  if (
    raw === undefined ||
    typeof raw !== 'object' ||
    raw === null ||
    Array.isArray(raw)
  ) {
    for (const category of KNOWN_CUE_CATEGORIES) {
      const def = DEFAULT_PER_CATEGORY_COOLDOWN_MS[category];
      if (def !== undefined) {
        resolved.set(category, def);
      }
    }
    return resolved;
  }
  const record = raw as Record<string, unknown>;
  for (const category of KNOWN_CUE_CATEGORIES) {
    if (!Object.prototype.hasOwnProperty.call(record, category)) {
      continue;
    }
    const candidate = record[category];
    if (
      typeof candidate === 'number' &&
      Number.isFinite(candidate) &&
      candidate >= 0
    ) {
      resolved.set(category, candidate);
    } else {
      const def = DEFAULT_PER_CATEGORY_COOLDOWN_MS[category];
      if (def !== undefined) {
        resolved.set(category, def);
      }
    }
  }
  return resolved;
}

function getIssueKey(cue: CoachingCue): string {
  return cue.issueKey && cue.issueKey.trim() !== ''
    ? cue.issueKey
    : cue.category;
}

function isGlobalCooldownBypass(cue: CoachingCue): boolean {
  if (cue.bypassGlobalCooldown === true) {
    return true;
  }
  return cue.category === 'pacing' && cue.priority === 'critical';
}

function compareCues(a: CoachingCue, b: CoachingCue): number {
  const categoryDiff =
    CUE_CATEGORY_RANK[b.category] - CUE_CATEGORY_RANK[a.category];
  if (categoryDiff !== 0) {
    return categoryDiff;
  }
  return CUE_PRIORITY_RANK[b.priority] - CUE_PRIORITY_RANK[a.priority];
}

/**
 * Pure priority & cooldown cue scheduler.
 * Enforces a global cooldown (~5.5s), per-issue cooldown (~12s), and per-category
 * anti-monopoly cooldowns (default `{ guard: 12_000 }`) while allowing critical
 * pacing warnings (30s / 10s) to bypass global and category cooldowns.
 */
export class CueScheduler {
  private readonly globalCooldownMs: number;
  private readonly perIssueCooldownMs: number;
  private readonly perCategoryCooldownMs: Map<CueCategory, number>;

  private lastEvaluatedMs: number | null = null;
  private lastGlobalCueAtMs: number | null = null;
  private lastCueByIssueMs = new Map<string, number>();
  private lastCueByCategoryMs = new Map<CueCategory, number>();

  constructor(options?: CueSchedulerOptions) {
    this.globalCooldownMs = resolveCooldownMs(
      options?.globalCooldownMs,
      DEFAULT_GLOBAL_COOLDOWN_MS,
    );
    this.perIssueCooldownMs = resolveCooldownMs(
      options?.perIssueCooldownMs,
      DEFAULT_PER_ISSUE_COOLDOWN_MS,
    );
    this.perCategoryCooldownMs = resolvePerCategoryCooldowns(
      options?.perCategoryCooldownMs,
    );
  }

  /**
   * Resets all global, per-issue, and per-category cooldown timers.
   */
  reset(): void {
    this.lastEvaluatedMs = null;
    this.lastGlobalCueAtMs = null;
    this.lastCueByIssueMs.clear();
    this.lastCueByCategoryMs.clear();
  }

  /**
   * Selects the highest-priority eligible cue from `candidates` at `nowMs`.
   * Returns `null` if no cue passes cooldowns or if `nowMs` is invalid / backwards.
   */
  selectCue(
    candidates: readonly CoachingCue[],
    nowMs: number,
  ): CoachingCue | null {
    if (
      !Array.isArray(candidates) ||
      candidates.length === 0 ||
      typeof nowMs !== 'number' ||
      !Number.isFinite(nowMs) ||
      nowMs < 0
    ) {
      return null;
    }

    if (this.lastEvaluatedMs !== null && nowMs < this.lastEvaluatedMs) {
      return null;
    }
    this.lastEvaluatedMs = nowMs;

    const globalBlocked =
      this.lastGlobalCueAtMs !== null &&
      nowMs - this.lastGlobalCueAtMs < this.globalCooldownMs;

    const eligible = candidates
      .filter((cue: CoachingCue) => {
        if (!cue || typeof cue.text !== 'string' || cue.text.trim() === '') {
          return false;
        }

        const issueKey = getIssueKey(cue);
        const lastIssueAt = this.lastCueByIssueMs.get(issueKey);
        if (
          lastIssueAt !== undefined &&
          nowMs - lastIssueAt < this.perIssueCooldownMs
        ) {
          return false;
        }

        const bypass = isGlobalCooldownBypass(cue);
        if (!bypass) {
          const categoryCooldownMs = this.perCategoryCooldownMs.get(
            cue.category,
          );
          if (categoryCooldownMs !== undefined && categoryCooldownMs > 0) {
            const lastCategoryAt = this.lastCueByCategoryMs.get(cue.category);
            if (
              lastCategoryAt !== undefined &&
              nowMs - lastCategoryAt < categoryCooldownMs
            ) {
              return false;
            }
          }

          if (globalBlocked) {
            return false;
          }
        }

        return true;
      })
      .sort(compareCues);

    if (eligible.length === 0) {
      return null;
    }

    const winner = eligible[0];
    const winnerKey = getIssueKey(winner);
    this.lastGlobalCueAtMs = nowMs;
    this.lastCueByIssueMs.set(winnerKey, nowMs);
    this.lastCueByCategoryMs.set(winner.category, nowMs);

    return { ...winner };
  }
}
