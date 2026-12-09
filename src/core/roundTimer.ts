import {
  ROUND_DURATIONS_SECONDS,
  type RoundDurationSeconds,
  type RoundPhase,
} from './types.js';

export const DEFAULT_COUNTDOWN_MS = 3000;
export const WARNING_30S_REMAINING_MS = 30_000;
export const WARNING_10S_REMAINING_MS = 10_000;

export type RoundTimerEvent =
  | {
      type: 'countdown_tick';
      secondsLeft: 3 | 2 | 1;
      timestampMs: number;
    }
  | {
      type: 'round_start';
      durationSeconds: RoundDurationSeconds;
      timestampMs: number;
    }
  | {
      type: 'warning_30s';
      remainingSeconds: number;
      timestampMs: number;
    }
  | {
      type: 'warning_10s';
      remainingSeconds: number;
      timestampMs: number;
    }
  | {
      type: 'round_end';
      durationSeconds: RoundDurationSeconds;
      elapsedActiveMs: number;
      endedEarly: boolean;
      timestampMs: number;
    };

export interface RoundTimerSnapshot {
  phase: RoundPhase;
  durationSeconds: RoundDurationSeconds;
  countdownRemainingMs: number;
  countdownSecondsRemaining: number;
  remainingActiveMs: number;
  remainingSeconds: number;
  elapsedActiveMs: number;
  elapsedSeconds: number;
}

export interface RoundTimerOptions {
  durationSeconds?: RoundDurationSeconds;
  countdownMs?: number;
}

function resolveDuration(
  candidate: unknown,
  fallback: RoundDurationSeconds = 180,
): RoundDurationSeconds {
  if (
    typeof candidate === 'number' &&
    Number.isFinite(candidate) &&
    (ROUND_DURATIONS_SECONDS as readonly number[]).includes(candidate)
  ) {
    return candidate as RoundDurationSeconds;
  }
  return fallback;
}

function isValidTimestamp(nowMs: number): boolean {
  return typeof nowMs === 'number' && Number.isFinite(nowMs) && nowMs >= 0;
}

/**
 * Pure, deterministic round timer state machine:
 * `idle` -> `countdown` (3s hands up) -> `active` <-> `paused` -> `ended`.
 * All timestamps are injected via method arguments; no wall-clock calls exist.
 */
export class RoundTimer {
  private phase: RoundPhase = 'idle';
  private durationSeconds: RoundDurationSeconds;
  private readonly countdownMs: number;

  private lastTimestampMs: number | null = null;
  private elapsedCountdownMs = 0;
  private elapsedActiveMs = 0;
  private lastCountdownEmitted: 3 | 2 | 1 | null = null;
  private warning30sEmitted = false;
  private warning10sEmitted = false;

  constructor(options?: RoundDurationSeconds | RoundTimerOptions) {
    if (typeof options === 'number') {
      this.durationSeconds = resolveDuration(options, 180);
      this.countdownMs = DEFAULT_COUNTDOWN_MS;
    } else {
      this.durationSeconds = resolveDuration(options?.durationSeconds, 180);
      const rawCountdown = options?.countdownMs;
      this.countdownMs =
        typeof rawCountdown === 'number' &&
        Number.isFinite(rawCountdown) &&
        rawCountdown >= 0
          ? rawCountdown
          : DEFAULT_COUNTDOWN_MS;
    }
  }

  private get durationMs(): number {
    return this.durationSeconds * 1000;
  }

  /**
   * Transitions from `idle` to `countdown` (or directly to `active` if countdownMs === 0).
   */
  start(nowMs: number): RoundTimerEvent[] {
    if (this.phase !== 'idle' || !isValidTimestamp(nowMs)) {
      return [];
    }

    this.lastTimestampMs = nowMs;
    this.elapsedCountdownMs = 0;
    this.elapsedActiveMs = 0;
    this.lastCountdownEmitted = null;
    this.warning30sEmitted = false;
    this.warning10sEmitted = false;

    if (this.countdownMs === 0) {
      this.phase = 'active';
      return [
        {
          type: 'round_start',
          durationSeconds: this.durationSeconds,
          timestampMs: nowMs,
        },
      ];
    }

    this.phase = 'countdown';
    const initialSecondsLeft = Math.min(
      3,
      Math.max(1, Math.ceil(this.countdownMs / 1000)),
    ) as 3 | 2 | 1;
    this.lastCountdownEmitted = initialSecondsLeft;

    return [
      {
        type: 'countdown_tick',
        secondsLeft: initialSecondsLeft,
        timestampMs: nowMs,
      },
    ];
  }

  /**
   * Advances timer state deterministically to `nowMs` and emits any threshold events.
   */
  tick(nowMs: number): RoundTimerEvent[] {
    if (!isValidTimestamp(nowMs)) {
      return [];
    }
    if (this.phase !== 'countdown' && this.phase !== 'active') {
      return [];
    }
    if (this.lastTimestampMs === null) {
      this.lastTimestampMs = nowMs;
      return [];
    }
    if (nowMs <= this.lastTimestampMs) {
      return [];
    }

    const deltaMs = nowMs - this.lastTimestampMs;
    this.lastTimestampMs = nowMs;
    const events: RoundTimerEvent[] = [];

    if (this.phase === 'countdown') {
      this.elapsedCountdownMs += deltaMs;

      if (this.elapsedCountdownMs < this.countdownMs) {
        const remainingCountdown = this.countdownMs - this.elapsedCountdownMs;
        const secondsLeft = Math.min(
          3,
          Math.max(1, Math.ceil(remainingCountdown / 1000)),
        ) as 3 | 2 | 1;
        if (
          this.lastCountdownEmitted === null ||
          secondsLeft < this.lastCountdownEmitted
        ) {
          this.lastCountdownEmitted = secondsLeft;
          events.push({
            type: 'countdown_tick',
            secondsLeft,
            timestampMs: nowMs,
          });
        }
        return events;
      }

      const overflowMs = this.elapsedCountdownMs - this.countdownMs;
      this.elapsedCountdownMs = this.countdownMs;
      this.phase = 'active';
      const roundStartTimestampMs = nowMs - overflowMs;

      events.push({
        type: 'round_start',
        durationSeconds: this.durationSeconds,
        timestampMs: roundStartTimestampMs,
      });

      this.advanceActive(overflowMs, nowMs, events);
      return events;
    }

    this.advanceActive(deltaMs, nowMs, events);
    return events;
  }

  private advanceActive(
    deltaMs: number,
    nowMs: number,
    events: RoundTimerEvent[],
  ): void {
    if (deltaMs > 0) {
      this.elapsedActiveMs = Math.min(
        this.durationMs,
        this.elapsedActiveMs + deltaMs,
      );
    }

    const remainingActiveMs = Math.max(0, this.durationMs - this.elapsedActiveMs);

    if (remainingActiveMs === 0) {
      this.phase = 'ended';
      this.warning30sEmitted = true;
      this.warning10sEmitted = true;
      events.push({
        type: 'round_end',
        durationSeconds: this.durationSeconds,
        elapsedActiveMs: this.elapsedActiveMs,
        endedEarly: false,
        timestampMs: nowMs,
      });
      return;
    }

    if (remainingActiveMs <= WARNING_10S_REMAINING_MS && !this.warning10sEmitted) {
      this.warning30sEmitted = true;
      this.warning10sEmitted = true;
      events.push({
        type: 'warning_10s',
        remainingSeconds: Math.ceil(remainingActiveMs / 1000),
        timestampMs: nowMs,
      });
      return;
    }

    if (remainingActiveMs <= WARNING_30S_REMAINING_MS && !this.warning30sEmitted) {
      this.warning30sEmitted = true;
      events.push({
        type: 'warning_30s',
        remainingSeconds: Math.ceil(remainingActiveMs / 1000),
        timestampMs: nowMs,
      });
    }
  }

  /**
   * Pauses an active round after settling elapsed active time up to `nowMs`.
   */
  pause(nowMs: number): RoundTimerEvent[] {
    if (this.phase !== 'active' || !isValidTimestamp(nowMs)) {
      return [];
    }

    const events = this.tick(nowMs);
    if (!events.some((event) => event.type === 'round_end')) {
      this.phase = 'paused';
    }
    return events;
  }

  /**
   * Resumes a paused round without counting paused duration.
   */
  resume(nowMs: number): RoundTimerEvent[] {
    if (this.phase !== 'paused' || !isValidTimestamp(nowMs)) {
      return [];
    }

    this.lastTimestampMs =
      this.lastTimestampMs === null
        ? nowMs
        : Math.max(this.lastTimestampMs, nowMs);
    this.phase = 'active';
    return [];
  }

  /**
   * Ends the current round early:
   * - From `countdown`: cancels cleanly back to `idle` without emitting `round_end`.
   * - From `active` or `paused`: transitions to `ended` and emits `round_end` with worked time.
   */
  endEarly(nowMs: number): RoundTimerEvent[] {
    if (this.phase === 'idle' || this.phase === 'ended') {
      return [];
    }

    const safeNow = isValidTimestamp(nowMs)
      ? this.lastTimestampMs === null
        ? nowMs
        : Math.max(this.lastTimestampMs, nowMs)
      : (this.lastTimestampMs ?? 0);

    if (this.phase === 'countdown') {
      this.reset();
      return [];
    }

    if (this.phase === 'active') {
      const deltaMs =
        this.lastTimestampMs === null
          ? 0
          : Math.max(0, safeNow - this.lastTimestampMs);
      this.lastTimestampMs = safeNow;
      if (deltaMs > 0) {
        this.elapsedActiveMs = Math.min(
          this.durationMs,
          this.elapsedActiveMs + deltaMs,
        );
      }
      this.phase = 'ended';
      this.warning30sEmitted = true;
      this.warning10sEmitted = true;
      return [
        {
          type: 'round_end',
          durationSeconds: this.durationSeconds,
          elapsedActiveMs: this.elapsedActiveMs,
          endedEarly: this.elapsedActiveMs < this.durationMs,
          timestampMs: safeNow,
        },
      ];
    }

    // phase === 'paused'
    this.phase = 'ended';
    this.lastTimestampMs = safeNow;
    return [
      {
        type: 'round_end',
        durationSeconds: this.durationSeconds,
        elapsedActiveMs: this.elapsedActiveMs,
        endedEarly: true,
        timestampMs: safeNow,
      },
    ];
  }

  /**
   * Resets timer state back to `idle`, optionally updating the configured round duration.
   */
  reset(durationSeconds?: RoundDurationSeconds): void {
    this.phase = 'idle';
    if (durationSeconds !== undefined) {
      this.durationSeconds = resolveDuration(
        durationSeconds,
        this.durationSeconds,
      );
    }
    this.lastTimestampMs = null;
    this.elapsedCountdownMs = 0;
    this.elapsedActiveMs = 0;
    this.lastCountdownEmitted = null;
    this.warning30sEmitted = false;
    this.warning10sEmitted = false;
  }

  /**
   * Returns a read-only snapshot of timer progress without mutating state.
   */
  getSnapshot(nowMs?: number): RoundTimerSnapshot {
    let phase = this.phase;
    let elapsedCountdownMs = this.elapsedCountdownMs;
    let elapsedActiveMs = this.elapsedActiveMs;

    if (
      nowMs !== undefined &&
      isValidTimestamp(nowMs) &&
      this.lastTimestampMs !== null &&
      nowMs > this.lastTimestampMs &&
      (this.phase === 'countdown' || this.phase === 'active')
    ) {
      const deltaMs = nowMs - this.lastTimestampMs;
      if (this.phase === 'countdown') {
        elapsedCountdownMs += deltaMs;
        if (elapsedCountdownMs >= this.countdownMs) {
          const overflowMs = elapsedCountdownMs - this.countdownMs;
          elapsedCountdownMs = this.countdownMs;
          phase = 'active';
          elapsedActiveMs = Math.min(this.durationMs, overflowMs);
          if (elapsedActiveMs >= this.durationMs) {
            phase = 'ended';
          }
        }
      } else {
        elapsedActiveMs = Math.min(this.durationMs, elapsedActiveMs + deltaMs);
        if (elapsedActiveMs >= this.durationMs) {
          phase = 'ended';
        }
      }
    }

    const countdownRemainingMs =
      phase === 'countdown'
        ? Math.max(0, this.countdownMs - elapsedCountdownMs)
        : 0;
    const countdownSecondsRemaining =
      phase === 'countdown' ? Math.ceil(countdownRemainingMs / 1000) : 0;
    const remainingActiveMs =
      phase === 'idle'
        ? this.durationMs
        : Math.max(0, this.durationMs - elapsedActiveMs);

    return {
      phase,
      durationSeconds: this.durationSeconds,
      countdownRemainingMs,
      countdownSecondsRemaining,
      remainingActiveMs,
      remainingSeconds: Math.ceil(remainingActiveMs / 1000),
      elapsedActiveMs,
      elapsedSeconds: elapsedActiveMs / 1000,
    };
  }
}
