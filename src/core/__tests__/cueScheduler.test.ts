import { describe, expect, it } from 'vitest';
import {
  CUE_CATEGORY_RANK,
  CueScheduler,
  DEFAULT_GLOBAL_COOLDOWN_MS,
  DEFAULT_PER_ISSUE_COOLDOWN_MS,
} from '../cueScheduler';
import type { CoachingCue, CueCategory, CuePriority } from '../types';

function makeCue(
  category: CueCategory,
  priority: CuePriority = 'medium',
  issueKey?: string,
  text = `Cue for ${category}`,
  bypassGlobalCooldown?: boolean,
): CoachingCue {
  return {
    id: `${category}-${issueKey ?? 'default'}`,
    category,
    priority,
    text,
    timestampMs: 0,
    issueKey,
    bypassGlobalCooldown,
  };
}

describe('CueScheduler', () => {
  it('orders category priority as pacing > guard > footwork > lull > head_movement > positive', () => {
    expect(CUE_CATEGORY_RANK.pacing).toBeGreaterThan(CUE_CATEGORY_RANK.guard);
    expect(CUE_CATEGORY_RANK.guard).toBeGreaterThan(CUE_CATEGORY_RANK.footwork);
    expect(CUE_CATEGORY_RANK.footwork).toBeGreaterThan(CUE_CATEGORY_RANK.lull);
    expect(CUE_CATEGORY_RANK.lull).toBeGreaterThan(CUE_CATEGORY_RANK.head_movement);
    expect(CUE_CATEGORY_RANK.head_movement).toBeGreaterThan(
      CUE_CATEGORY_RANK.positive,
    );

    const scheduler = new CueScheduler();
    const selected = scheduler.selectCue(
      [
        makeCue('positive', 'low', 'good'),
        makeCue('head_movement', 'medium', 'head'),
        makeCue('lull', 'medium', 'lull'),
        makeCue('footwork', 'high', 'crossed_feet'),
        makeCue('guard', 'high', 'left_guard_drop'),
      ],
      1000,
    );

    expect(selected?.category).toBe('guard');

    const selectedFootwork = scheduler.selectCue(
      [
        makeCue('positive', 'low', 'good'),
        makeCue('head_movement', 'medium', 'head'),
        makeCue('lull', 'medium', 'lull'),
        makeCue('footwork', 'high', 'crossed_feet'),
      ],
      10_000,
    );
    expect(selectedFootwork?.category).toBe('footwork');
  });

  it('enforces default 5500ms global cooldown and 12000ms per-issue cooldown', () => {
    const scheduler = new CueScheduler();
    expect(DEFAULT_GLOBAL_COOLDOWN_MS).toBe(5500);
    expect(DEFAULT_PER_ISSUE_COOLDOWN_MS).toBe(12_000);

    const guardLeft = makeCue('guard', 'high', 'left_guard_drop');
    const guardRight = makeCue('guard', 'high', 'right_guard_drop');
    const lull = makeCue('lull', 'medium', 'inactivity_lull');

    // First cue fires at t=1000
    expect(scheduler.selectCue([guardLeft], 1000)?.issueKey).toBe(
      'left_guard_drop',
    );

    // Within 5500ms global cooldown -> even different issue is blocked
    expect(scheduler.selectCue([lull, guardRight], 6499)).toBeNull();

    // At 6500ms (5500ms elapsed) -> different issue passes, same issue still blocked by 12000ms per-issue cooldown
    expect(scheduler.selectCue([guardLeft], 6500)).toBeNull();
    expect(scheduler.selectCue([guardLeft, guardRight], 6500)?.issueKey).toBe(
      'right_guard_drop',
    );

    // At 12_999ms (11_999ms since t=1000) -> guardLeft still blocked
    expect(scheduler.selectCue([guardLeft], 12_999)).toBeNull();

    // At 13_000ms (12_000ms since t=1000 and 6500ms since t=6500) -> guardLeft allowed again
    expect(scheduler.selectCue([guardLeft], 13_000)?.issueKey).toBe(
      'left_guard_drop',
    );
  });

  it('allows critical pacing cues (30s / 10s warnings) to bypass global cooldown while keeping per-issue cooldown', () => {
    const scheduler = new CueScheduler();

    const guardCue = makeCue('guard', 'high', 'left_guard_drop');
    const warning30 = makeCue(
      'pacing',
      'critical',
      'warning_30s',
      '30 seconds left!',
    );
    const warning10 = makeCue(
      'pacing',
      'critical',
      'warning_10s',
      '10 seconds left!',
    );

    expect(scheduler.selectCue([guardCue], 10_000)?.issueKey).toBe(
      'left_guard_drop',
    );

    // 500ms later (inside global cooldown), critical warning_30s bypasses global cooldown
    expect(scheduler.selectCue([warning30], 10_500)?.issueKey).toBe(
      'warning_30s',
    );

    // Duplicate warning_30s within its own 12s per-issue cooldown is blocked
    expect(scheduler.selectCue([warning30], 11_000)).toBeNull();

    // Lower-priority cue right after warning_30s still respects updated global cooldown
    expect(scheduler.selectCue([makeCue('lull', 'medium', 'lull')], 12_000)).toBeNull();

    // Distinct warning_10s can bypass global cooldown when triggered
    expect(scheduler.selectCue([warning10], 14_000)?.issueKey).toBe(
      'warning_10s',
    );
  });

  it('handles non-monotonic/backwards, NaN, Infinity, empty candidates, and reset safely', () => {
    const scheduler = new CueScheduler();
    const cue = makeCue('guard', 'high', 'left_guard_drop');

    expect(scheduler.selectCue([], 1000)).toBeNull();
    expect(scheduler.selectCue([makeCue('guard', 'high', 'blank', '   ')], 1000)).toBeNull();
    expect(scheduler.selectCue([cue], NaN)).toBeNull();
    expect(scheduler.selectCue([cue], Infinity)).toBeNull();
    expect(scheduler.selectCue([cue], -100)).toBeNull();

    expect(scheduler.selectCue([cue], 10_000)?.issueKey).toBe('left_guard_drop');

    // Backwards timestamp does not bypass cooldown or corrupt state
    expect(scheduler.selectCue([makeCue('lull', 'medium', 'lull')], 5000)).toBeNull();
    expect(scheduler.selectCue([cue], 9000)).toBeNull();

    // Reset restores immediate availability and allows earlier timestamps
    scheduler.reset();
    expect(scheduler.selectCue([cue], 500)?.issueKey).toBe('left_guard_drop');
  });
});
