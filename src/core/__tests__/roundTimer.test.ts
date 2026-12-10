import { describe, expect, it } from 'vitest';
import { DEFAULT_COUNTDOWN_MS, RoundTimer } from '../roundTimer';

describe('RoundTimer', () => {
  it('completes a full 1-minute round lifecycle with countdown, warnings, and end', () => {
    const timer = new RoundTimer(60);
    expect(timer.getSnapshot()).toMatchObject({
      phase: 'idle',
      durationSeconds: 60,
      remainingSeconds: 60,
      elapsedSeconds: 0,
      countdownSecondsRemaining: 0,
    });

    expect(timer.start(1000)).toEqual([
      { type: 'countdown_tick', secondsLeft: 3, timestampMs: 1000 },
    ]);
    expect(timer.getSnapshot().phase).toBe('countdown');

    expect(timer.tick(2000)).toEqual([
      { type: 'countdown_tick', secondsLeft: 2, timestampMs: 2000 },
    ]);
    expect(timer.tick(3000)).toEqual([
      { type: 'countdown_tick', secondsLeft: 1, timestampMs: 3000 },
    ]);
    expect(timer.tick(4000)).toEqual([
      { type: 'round_start', durationSeconds: 60, timestampMs: 4000 },
    ]);
    expect(timer.getSnapshot().phase).toBe('active');

    // Before 30s warning
    expect(timer.tick(33_999)).toEqual([]);
    // Exact 30s warning (30s active elapsed -> 30s remaining)
    expect(timer.tick(34_000)).toEqual([
      { type: 'warning_30s', remainingSeconds: 30, timestampMs: 34_000 },
    ]);
    // Does not repeat 30s warning
    expect(timer.tick(35_000)).toEqual([]);

    // Exact 10s warning (50s active elapsed -> 10s remaining)
    expect(timer.tick(54_000)).toEqual([
      { type: 'warning_10s', remainingSeconds: 10, timestampMs: 54_000 },
    ]);

    // End of 60s round
    expect(timer.tick(64_000)).toEqual([
      {
        type: 'round_end',
        durationSeconds: 60,
        elapsedActiveMs: 60_000,
        endedEarly: false,
        timestampMs: 64_000,
      },
    ]);
    expect(timer.getSnapshot()).toMatchObject({
      phase: 'ended',
      elapsedActiveMs: 60_000,
      elapsedSeconds: 60,
      remainingActiveMs: 0,
      remainingSeconds: 0,
    });
  });

  it('supports 2-minute and 3-minute rounds and zero-countdown mode', () => {
    const twoMin = new RoundTimer(120);
    expect(twoMin.start(0)).toEqual([
      { type: 'countdown_tick', secondsLeft: 3, timestampMs: 0 },
    ]);
    expect(twoMin.tick(DEFAULT_COUNTDOWN_MS)).toEqual([
      { type: 'round_start', durationSeconds: 120, timestampMs: 3000 },
    ]);
    expect(twoMin.tick(93_000)).toEqual([
      { type: 'warning_30s', remainingSeconds: 30, timestampMs: 93_000 },
    ]);
    expect(twoMin.tick(113_000)).toEqual([
      { type: 'warning_10s', remainingSeconds: 10, timestampMs: 113_000 },
    ]);
    expect(twoMin.tick(123_000)).toEqual([
      {
        type: 'round_end',
        durationSeconds: 120,
        elapsedActiveMs: 120_000,
        endedEarly: false,
        timestampMs: 123_000,
      },
    ]);

    const threeMinNoCountdown = new RoundTimer({
      durationSeconds: 180,
      countdownMs: 0,
    });
    expect(threeMinNoCountdown.start(500)).toEqual([
      { type: 'round_start', durationSeconds: 180, timestampMs: 500 },
    ]);
    expect(threeMinNoCountdown.tick(150_500)).toEqual([
      { type: 'warning_30s', remainingSeconds: 30, timestampMs: 150_500 },
    ]);
    expect(threeMinNoCountdown.tick(170_500)).toEqual([
      { type: 'warning_10s', remainingSeconds: 10, timestampMs: 170_500 },
    ]);
    expect(threeMinNoCountdown.tick(180_500)).toEqual([
      {
        type: 'round_end',
        durationSeconds: 180,
        elapsedActiveMs: 180_000,
        endedEarly: false,
        timestampMs: 180_500,
      },
    ]);
  });

  it('pauses and resumes without counting paused time', () => {
    const timer = new RoundTimer({ durationSeconds: 60, countdownMs: 0 });
    timer.start(1000);
    timer.tick(11_000); // 10s worked

    expect(timer.pause(16_000)).toEqual([]); // settles additional 5s -> 15s worked
    expect(timer.getSnapshot().phase).toBe('paused');
    expect(timer.getSnapshot().elapsedActiveMs).toBe(15_000);

    // Ticks while paused are ignored
    expect(timer.tick(50_000)).toEqual([]);
    expect(timer.getSnapshot().elapsedActiveMs).toBe(15_000);

    // Resume after 40s pause
    expect(timer.resume(56_000)).toEqual([]);
    expect(timer.getSnapshot().phase).toBe('active');
    expect(timer.getSnapshot().elapsedActiveMs).toBe(15_000);

    // 15s more active -> 30s worked, 30s left -> warning_30s
    expect(timer.tick(71_000)).toEqual([
      { type: 'warning_30s', remainingSeconds: 30, timestampMs: 71_000 },
    ]);
  });

  it('handles endEarly from active, paused, countdown, idle, and ended cleanly', () => {
    // From active
    const activeTimer = new RoundTimer({ durationSeconds: 180, countdownMs: 0 });
    activeTimer.start(0);
    activeTimer.tick(45_000);
    expect(activeTimer.endEarly(50_000)).toEqual([
      {
        type: 'round_end',
        durationSeconds: 180,
        elapsedActiveMs: 50_000,
        endedEarly: true,
        timestampMs: 50_000,
      },
    ]);
    expect(activeTimer.getSnapshot().phase).toBe('ended');
    expect(activeTimer.endEarly(55_000)).toEqual([]);

    // From paused (does not include paused duration)
    const pausedTimer = new RoundTimer({ durationSeconds: 120, countdownMs: 0 });
    pausedTimer.start(1000);
    pausedTimer.pause(21_000); // 20s active
    expect(pausedTimer.endEarly(90_000)).toEqual([
      {
        type: 'round_end',
        durationSeconds: 120,
        elapsedActiveMs: 20_000,
        endedEarly: true,
        timestampMs: 90_000,
      },
    ]);
    expect(pausedTimer.getSnapshot().phase).toBe('ended');

    // From countdown -> returns to idle without emitting round_end
    const countdownTimer = new RoundTimer(60);
    countdownTimer.start(100);
    expect(countdownTimer.endEarly(1500)).toEqual([]);
    expect(countdownTimer.getSnapshot()).toMatchObject({
      phase: 'idle',
      elapsedActiveMs: 0,
      remainingSeconds: 60,
    });

    // From active crossing warning_30s / warning_10s threshold -> emits ONLY round_end (no stale warnings)
    const activeCrossingWarning = new RoundTimer({
      durationSeconds: 60,
      countdownMs: 0,
    });
    activeCrossingWarning.start(0);
    activeCrossingWarning.tick(10_000);
    expect(activeCrossingWarning.endEarly(35_000)).toEqual([
      {
        type: 'round_end',
        durationSeconds: 60,
        elapsedActiveMs: 35_000,
        endedEarly: true,
        timestampMs: 35_000,
      },
    ]);

    const activeCrossing10s = new RoundTimer({
      durationSeconds: 60,
      countdownMs: 0,
    });
    activeCrossing10s.start(0);
    activeCrossing10s.tick(10_000);
    expect(activeCrossing10s.endEarly(55_000)).toEqual([
      {
        type: 'round_end',
        durationSeconds: 60,
        elapsedActiveMs: 55_000,
        endedEarly: true,
        timestampMs: 55_000,
      },
    ]);

    // From idle -> no-op
    expect(countdownTimer.endEarly(2000)).toEqual([]);
  });

  it('handles huge time jumps (tab backgrounded) without negative time or duplicate events', () => {
    // Jump from countdown past 3s countdown and 2s into active round
    const timer = new RoundTimer(60);
    timer.start(0);
    expect(timer.tick(5000)).toEqual([
      { type: 'round_start', durationSeconds: 60, timestampMs: 3000 },
    ]);
    expect(timer.getSnapshot()).toMatchObject({
      phase: 'active',
      elapsedActiveMs: 2000,
      remainingActiveMs: 58_000,
    });

    // Jump directly past entire remaining round (no stale 30s/10s warnings fired on completion)
    expect(timer.tick(500_000)).toEqual([
      {
        type: 'round_end',
        durationSeconds: 60,
        elapsedActiveMs: 60_000,
        endedEarly: false,
        timestampMs: 500_000,
      },
    ]);
    expect(timer.tick(600_000)).toEqual([]);
  });

  it('ignores non-monotonic/backwards, NaN, Infinity, and negative timestamps safely', () => {
    const timer = new RoundTimer(60);
    expect(timer.start(NaN)).toEqual([]);
    expect(timer.start(-100)).toEqual([]);
    expect(timer.start(Infinity)).toEqual([]);
    expect(timer.getSnapshot().phase).toBe('idle');

    timer.start(1000);
    expect(timer.tick(2500)).toEqual([
      { type: 'countdown_tick', secondsLeft: 2, timestampMs: 2500 },
    ]);

    // Backwards and invalid ticks do not corrupt state
    expect(timer.tick(2000)).toEqual([]);
    expect(timer.tick(NaN)).toEqual([]);
    expect(timer.tick(Infinity)).toEqual([]);
    expect(timer.tick(-50)).toEqual([]);
    expect(timer.getSnapshot().countdownRemainingMs).toBe(1500);

    // Advancing forward from 2500 transitions smoothly
    expect(timer.tick(4000)).toEqual([
      { type: 'round_start', durationSeconds: 60, timestampMs: 4000 },
    ]);

    // Backwards pause/resume/endEarly checks
    expect(timer.pause(NaN)).toEqual([]);
    expect(timer.getSnapshot().phase).toBe('active');
    timer.pause(5000);
    expect(timer.resume(NaN)).toEqual([]);
    expect(timer.getSnapshot().phase).toBe('paused');
    expect(timer.resume(3000)).toEqual([]);
    expect(timer.tick(6000)).toEqual([]);
    expect(timer.getSnapshot().elapsedActiveMs).toBe(2000);
  });

  it('clamps/rounds numeric durations, rejects non-finite durations, ignores invalid state transitions, and supports reset', () => {
    const fallbackTimer = new RoundTimer('90' as never); // falls back to 180
    expect(fallbackTimer.getSnapshot().durationSeconds).toBe(180);

    const nanTimer = new RoundTimer({ durationSeconds: NaN });
    expect(nanTimer.getSnapshot().durationSeconds).toBe(180);

    const clampedLow = new RoundTimer(4);
    expect(clampedLow.getSnapshot().durationSeconds).toBe(10);

    const clampedHigh = new RoundTimer(900);
    expect(clampedHigh.getSnapshot().durationSeconds).toBe(600);

    const rounded = new RoundTimer(44.6);
    expect(rounded.getSnapshot().durationSeconds).toBe(45);

    const timer = new RoundTimer(90);
    expect(timer.getSnapshot().durationSeconds).toBe(90);

    expect(timer.pause(0)).toEqual([]);
    expect(timer.resume(0)).toEqual([]);
    expect(timer.tick(100)).toEqual([]);

    timer.start(0);
    // Cannot start again while in countdown or pause during countdown
    expect(timer.start(100)).toEqual([]);
    expect(timer.pause(100)).toEqual([]);
    expect(timer.resume(100)).toEqual([]);

    timer.tick(3000);
    expect(timer.start(3100)).toEqual([]);
    expect(timer.resume(3100)).toEqual([]);

    timer.reset(NaN);
    expect(timer.getSnapshot().durationSeconds).toBe(90);

    timer.reset(60);
    expect(timer.getSnapshot()).toMatchObject({
      phase: 'idle',
      durationSeconds: 60,
      elapsedActiveMs: 0,
      remainingSeconds: 60,
    });
    expect(timer.start(10)).toEqual([
      { type: 'countdown_tick', secondsLeft: 3, timestampMs: 10 },
    ]);
  });

  it('fires warning_30s only when duration > 30s and warning_10s only when duration > 10s across 10s..600s rounds', () => {
    // 10s round: zero warnings (no bogus immediate warning_10s at 0ms!)
    const tenSec = new RoundTimer({ durationSeconds: 10, countdownMs: 0 });
    expect(tenSec.start(0)).toEqual([
      { type: 'round_start', durationSeconds: 10, timestampMs: 0 },
    ]);
    expect(tenSec.tick(1)).toEqual([]);
    expect(tenSec.tick(5_000)).toEqual([]);
    expect(tenSec.tick(9_999)).toEqual([]);
    expect(tenSec.tick(10_000)).toEqual([
      {
        type: 'round_end',
        durationSeconds: 10,
        elapsedActiveMs: 10_000,
        endedEarly: false,
        timestampMs: 10_000,
      },
    ]);

    // 15s round: no warning_30s, fires warning_10s at 5s elapsed (10s remaining)
    const fifteenSec = new RoundTimer({ durationSeconds: 15, countdownMs: 0 });
    fifteenSec.start(0);
    expect(fifteenSec.tick(4_999)).toEqual([]);
    expect(fifteenSec.tick(5_000)).toEqual([
      { type: 'warning_10s', remainingSeconds: 10, timestampMs: 5_000 },
    ]);
    expect(fifteenSec.tick(15_000)).toEqual([
      {
        type: 'round_end',
        durationSeconds: 15,
        elapsedActiveMs: 15_000,
        endedEarly: false,
        timestampMs: 15_000,
      },
    ]);

    // 30s round: no warning_30s, fires warning_10s at 20s elapsed
    const thirtySec = new RoundTimer({ durationSeconds: 30, countdownMs: 0 });
    thirtySec.start(0);
    expect(thirtySec.tick(10_000)).toEqual([]);
    expect(thirtySec.tick(20_000)).toEqual([
      { type: 'warning_10s', remainingSeconds: 10, timestampMs: 20_000 },
    ]);

    // 31s round: fires warning_30s at 1s elapsed and warning_10s at 21s elapsed
    const thirtyOneSec = new RoundTimer({ durationSeconds: 31, countdownMs: 0 });
    thirtyOneSec.start(0);
    expect(thirtyOneSec.tick(1_000)).toEqual([
      { type: 'warning_30s', remainingSeconds: 30, timestampMs: 1_000 },
    ]);
    expect(thirtyOneSec.tick(21_000)).toEqual([
      { type: 'warning_10s', remainingSeconds: 10, timestampMs: 21_000 },
    ]);

    // 600s (10m) max round: fires warnings at 570s and 590s and ends at 600s
    const tenMin = new RoundTimer({ durationSeconds: 600, countdownMs: 0 });
    tenMin.start(0);
    expect(tenMin.tick(570_000)).toEqual([
      { type: 'warning_30s', remainingSeconds: 30, timestampMs: 570_000 },
    ]);
    expect(tenMin.tick(590_000)).toEqual([
      { type: 'warning_10s', remainingSeconds: 10, timestampMs: 590_000 },
    ]);
    expect(tenMin.tick(600_000)).toEqual([
      {
        type: 'round_end',
        durationSeconds: 600,
        elapsedActiveMs: 600_000,
        endedEarly: false,
        timestampMs: 600_000,
      },
    ]);
  });

  it('computes non-mutating projected snapshots when nowMs is passed to getSnapshot', () => {
    const timer = new RoundTimer(60);
    timer.start(0);

    const projected = timer.getSnapshot(15_000);
    expect(projected).toMatchObject({
      phase: 'active',
      elapsedActiveMs: 12_000,
      remainingActiveMs: 48_000,
    });

    // Internal timer state remains unchanged
    expect(timer.getSnapshot()).toMatchObject({
      phase: 'countdown',
      countdownRemainingMs: 3000,
      elapsedActiveMs: 0,
    });
  });
});
