import {
  CUE_PRIORITY_RANK,
  type CoachingCue,
  type CueCategory,
} from './types.js';

export const DEFAULT_GLOBAL_COOLDOWN_MS = 5500;
export const DEFAULT_PER_ISSUE_COOLDOWN_MS = 12_000;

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
}

function resolveCooldownMs(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return value;
  }
  return fallback;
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
 * Enforces a global cooldown (~5.5s) and per-issue cooldown (~12s) while allowing
 * critical pacing warnings (30s / 10s) to bypass the global cooldown.
 */
export class CueScheduler {
  private readonly globalCooldownMs: number;
  private readonly perIssueCooldownMs: number;

  private lastEvaluatedMs: number | null = null;
  private lastGlobalCueAtMs: number | null = null;
  private lastCueByIssueMs = new Map<string, number>();

  constructor(options?: CueSchedulerOptions) {
    this.globalCooldownMs = resolveCooldownMs(
      options?.globalCooldownMs,
      DEFAULT_GLOBAL_COOLDOWN_MS,
    );
    this.perIssueCooldownMs = resolveCooldownMs(
      options?.perIssueCooldownMs,
      DEFAULT_PER_ISSUE_COOLDOWN_MS,
    );
  }

  /**
   * Resets all global and per-issue cooldown timers.
   */
  reset(): void {
    this.lastEvaluatedMs = null;
    this.lastGlobalCueAtMs = null;
    this.lastCueByIssueMs.clear();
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
      .filter((cue) => {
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

        if (globalBlocked && !isGlobalCooldownBypass(cue)) {
          return false;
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

    return { ...winner };
  }
}
