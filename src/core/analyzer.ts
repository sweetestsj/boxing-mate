import {
  POSE_LANDMARK,
  ROUND_DURATIONS_SECONDS,
  type CoachingCue,
  type GuardDropEvent,
  type HeadMovementRating,
  type PoseFrame,
  type PoseLandmark,
  type PunchEvent,
  type PunchSide,
  type RoundDurationSeconds,
  type RoundTelemetry,
} from './types.js';

export const DEFAULT_GUARD_DROP_DEBOUNCE_MS = 450;
export const DEFAULT_LULL_THRESHOLD_MS = 5000;
export const DEFAULT_HEAD_WINDOW_MS = 3000;
export const DEFAULT_MIN_VISIBILITY = 0.45;
export const DEFAULT_MAX_FRAME_GAP_MS = 1500;

const MIN_EFFECTIVE_ELAPSED_MS = 1;
const MIN_SHOULDER_WIDTH = 0.03;
const PUNCH_EXTEND_REACH_RATIO = 1.12;
const PUNCH_RETRACT_REACH_RATIO = 0.95;
const PUNCH_MIN_ELBOW_ANGLE_DEG = 130;
const PUNCH_RETRACT_ELBOW_ANGLE_DEG = 115;
const PUNCH_MIN_SPEED_NORM = 1.5;
const PUNCH_REFRACTORY_MS = 180;
const PUNCH_GUARD_GRACE_MS = 250;

const HEAD_LOW_VARIANCE_THRESHOLD = 0.0025;
const HEAD_HIGH_VARIANCE_THRESHOLD = 0.015;
const HEAD_MIN_WINDOW_SPAN_MS = 2000;
const HEAD_MIN_SAMPLES = 5;
const HEAD_CENTER_LINE_OFFSET = 0.18;

const POSITIVE_WINDOW_MS = 8000;
const POSITIVE_MIN_RECENT_PUNCHES = 4;
const POSITIVE_MIN_GUARD_DISCIPLINE = 85;

export interface BoxingAnalyzerOptions {
  roundDurationSeconds?: RoundDurationSeconds;
  guardDropDebounceMs?: number;
  lullThresholdMs?: number;
  headWindowMs?: number;
  minVisibility?: number;
  maxFrameGapMs?: number;
}

interface ArmTrackingState {
  phase: 'retracted' | 'extended';
  lastWrist: PoseLandmark | null;
  lastPunchActiveOffsetMs: number | null;
  dropCandidateActiveStartMs: number | null;
  dropActive: boolean;
  activeDropEventIndex: number | null;
  dropCountedInDisciplineMs: number;
}

interface HeadSample {
  activeOffsetMs: number;
  normX: number;
  normY: number;
}

function createInitialArmState(): ArmTrackingState {
  return {
    phase: 'retracted',
    lastWrist: null,
    lastPunchActiveOffsetMs: null,
    dropCandidateActiveStartMs: null,
    dropActive: false,
    activeDropEventIndex: null,
    dropCountedInDisciplineMs: 0,
  };
}

function clearTransientArmTracking(arm: ArmTrackingState): void {
  arm.phase = 'retracted';
  arm.lastWrist = null;
  arm.dropCandidateActiveStartMs = null;
  arm.dropActive = false;
  arm.activeDropEventIndex = null;
  arm.dropCountedInDisciplineMs = 0;
}

function resolveDuration(candidate: unknown): RoundDurationSeconds {
  if (
    typeof candidate === 'number' &&
    Number.isFinite(candidate) &&
    (ROUND_DURATIONS_SECONDS as readonly number[]).includes(candidate)
  ) {
    return candidate as RoundDurationSeconds;
  }
  return 180;
}

function isValidLandmark(
  landmark: PoseLandmark | undefined,
  minVisibility: number,
): landmark is PoseLandmark {
  if (!landmark || typeof landmark !== 'object') {
    return false;
  }
  if (
    !Number.isFinite(landmark.x) ||
    !Number.isFinite(landmark.y) ||
    !Number.isFinite(landmark.z)
  ) {
    return false;
  }
  if (landmark.visibility !== undefined) {
    if (
      !Number.isFinite(landmark.visibility) ||
      landmark.visibility < minVisibility
    ) {
      return false;
    }
  }
  return true;
}

function distance3D(a: PoseLandmark, b: PoseLandmark): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function computeElbowAngleDeg(
  shoulder: PoseLandmark,
  elbow: PoseLandmark,
  wrist: PoseLandmark,
): number {
  const v1x = shoulder.x - elbow.x;
  const v1y = shoulder.y - elbow.y;
  const v1z = shoulder.z - elbow.z;
  const v2x = wrist.x - elbow.x;
  const v2y = wrist.y - elbow.y;
  const v2z = wrist.z - elbow.z;

  const mag1 = Math.hypot(v1x, v1y, v1z);
  const mag2 = Math.hypot(v2x, v2y, v2z);
  if (mag1 < 1e-6 || mag2 < 1e-6) {
    return 0;
  }

  const cosTheta = Math.max(
    -1,
    Math.min(1, (v1x * v2x + v1y * v2y + v1z * v2z) / (mag1 * mag2)),
  );
  return (Math.acos(cosTheta) * 180) / Math.PI;
}

function classifyHeadMovement(variance: number): HeadMovementRating {
  if (variance >= HEAD_HIGH_VARIANCE_THRESHOLD) {
    return 'high';
  }
  if (variance >= HEAD_LOW_VARIANCE_THRESHOLD) {
    return 'moderate';
  }
  return 'low';
}

function roundMetric(value: number, decimals = 1): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  const factor = 10 ** decimals;
  const rounded = Math.round(value * factor) / factor;
  return Number.isFinite(rounded) ? rounded : 0;
}

/**
 * Pure, deterministic, DOM-free boxing pose heuristics engine.
 * Processes timestamped MediaPipe 33-landmark `PoseFrame`s to extract punch volume,
 * guard discipline, inactivity lulls, head movement variance, and candidate cues.
 *
 * Tracks active elapsed time independently of wall-clock pauses and frame discontinuities
 * (`dt > maxFrameGapMs` or explicit `notifyPause()`), preventing phantom guard drops,
 * false inactivity lulls, or skewed pace splits across pauses.
 */
export class BoxingAnalyzer {
  private roundDurationSeconds: RoundDurationSeconds;
  private readonly guardDropDebounceMs: number;
  private readonly lullThresholdMs: number;
  private readonly headWindowMs: number;
  private readonly minVisibility: number;
  private readonly maxFrameGapMs: number;

  private lastTimestampMs: number | null = null;
  private activeElapsedMs = 0;
  private lastActivityActiveOffsetMs = 0;
  private hasPauseBreak = false;

  private leftArm: ArmTrackingState = createInitialArmState();
  private rightArm: ArmTrackingState = createInitialArmState();

  private punchEvents: PunchEvent[] = [];
  private punchActiveOffsetsMs: number[] = [];
  private leftPunches = 0;
  private rightPunches = 0;

  private guardDropEvents: GuardDropEvent[] = [];
  private leftGuardDropCount = 0;
  private rightGuardDropCount = 0;
  private evaluatedHandSlotMs = 0;
  private droppedHandSlotMs = 0;

  private lullActive = false;
  private lullCount = 0;
  private longestLullSeconds = 0;

  private headSamples: HeadSample[] = [];
  private latestHeadVariance = 0;
  private headVarianceSum = 0;
  private headVarianceObservations = 0;

  private cuesDelivered: CoachingCue[] = [];
  private cueSequence = 0;

  constructor(options?: BoxingAnalyzerOptions) {
    this.roundDurationSeconds = resolveDuration(options?.roundDurationSeconds);
    this.guardDropDebounceMs =
      typeof options?.guardDropDebounceMs === 'number' &&
      Number.isFinite(options.guardDropDebounceMs) &&
      options.guardDropDebounceMs >= 0
        ? options.guardDropDebounceMs
        : DEFAULT_GUARD_DROP_DEBOUNCE_MS;
    this.lullThresholdMs =
      typeof options?.lullThresholdMs === 'number' &&
      Number.isFinite(options.lullThresholdMs) &&
      options.lullThresholdMs > 0
        ? options.lullThresholdMs
        : DEFAULT_LULL_THRESHOLD_MS;
    this.headWindowMs =
      typeof options?.headWindowMs === 'number' &&
      Number.isFinite(options.headWindowMs) &&
      options.headWindowMs > 0
        ? options.headWindowMs
        : DEFAULT_HEAD_WINDOW_MS;
    this.minVisibility =
      typeof options?.minVisibility === 'number' &&
      Number.isFinite(options.minVisibility) &&
      options.minVisibility >= 0 &&
      options.minVisibility <= 1
        ? options.minVisibility
        : DEFAULT_MIN_VISIBILITY;
    this.maxFrameGapMs =
      typeof options?.maxFrameGapMs === 'number' &&
      Number.isFinite(options.maxFrameGapMs) &&
      options.maxFrameGapMs > 0
        ? options.maxFrameGapMs
        : DEFAULT_MAX_FRAME_GAP_MS;
  }

  /**
   * Signals an explicit pause / tracking break so the next resumed frame does not
   * bridge transient guard drops, velocity spikes, or rolling head samples across the pause.
   */
  notifyPause(): void {
    this.hasPauseBreak = true;
    clearTransientArmTracking(this.leftArm);
    clearTransientArmTracking(this.rightArm);
    this.headSamples = [];
  }

  /**
   * Resets all accumulated telemetry, hysteresis, and rolling windows.
   */
  reset(roundDurationSeconds?: RoundDurationSeconds): void {
    if (roundDurationSeconds !== undefined) {
      this.roundDurationSeconds = resolveDuration(roundDurationSeconds);
    }
    this.lastTimestampMs = null;
    this.activeElapsedMs = 0;
    this.lastActivityActiveOffsetMs = 0;
    this.hasPauseBreak = false;
    this.leftArm = createInitialArmState();
    this.rightArm = createInitialArmState();
    this.punchEvents = [];
    this.punchActiveOffsetsMs = [];
    this.leftPunches = 0;
    this.rightPunches = 0;
    this.guardDropEvents = [];
    this.leftGuardDropCount = 0;
    this.rightGuardDropCount = 0;
    this.evaluatedHandSlotMs = 0;
    this.droppedHandSlotMs = 0;
    this.lullActive = false;
    this.lullCount = 0;
    this.longestLullSeconds = 0;
    this.headSamples = [];
    this.latestHeadVariance = 0;
    this.headVarianceSum = 0;
    this.headVarianceObservations = 0;
    this.cuesDelivered = [];
    this.cueSequence = 0;
  }

  /**
   * Records an externally scheduled/delivered cue into round telemetry.
   */
  recordCueDelivered(cue: CoachingCue): void {
    this.cuesDelivered.push({ ...cue });
  }

  /**
   * Processes one `PoseFrame` and returns candidate coaching cues detected on this frame.
   * Invalid, low-visibility, NaN, or out-of-order frames are gracefully ignored.
   */
  processFrame(frame: PoseFrame): CoachingCue[] {
    if (
      !frame ||
      typeof frame !== 'object' ||
      !Number.isFinite(frame.timestampMs) ||
      frame.timestampMs < 0 ||
      !Array.isArray(frame.landmarks)
    ) {
      return [];
    }

    const timestampMs = frame.timestampMs;
    if (this.lastTimestampMs !== null && timestampMs <= this.lastTimestampMs) {
      return [];
    }

    const landmarks = frame.landmarks;
    const nose = landmarks[POSE_LANDMARK.NOSE];
    const leftShoulder = landmarks[POSE_LANDMARK.LEFT_SHOULDER];
    const rightShoulder = landmarks[POSE_LANDMARK.RIGHT_SHOULDER];
    const leftElbow = landmarks[POSE_LANDMARK.LEFT_ELBOW];
    const rightElbow = landmarks[POSE_LANDMARK.RIGHT_ELBOW];
    const leftWrist = landmarks[POSE_LANDMARK.LEFT_WRIST];
    const rightWrist = landmarks[POSE_LANDMARK.RIGHT_WRIST];

    if (
      !isValidLandmark(nose, this.minVisibility) ||
      !isValidLandmark(leftShoulder, this.minVisibility) ||
      !isValidLandmark(rightShoulder, this.minVisibility) ||
      !isValidLandmark(leftElbow, this.minVisibility) ||
      !isValidLandmark(rightElbow, this.minVisibility) ||
      !isValidLandmark(leftWrist, this.minVisibility) ||
      !isValidLandmark(rightWrist, this.minVisibility)
    ) {
      return [];
    }

    const shoulderWidth = Math.hypot(
      leftShoulder.x - rightShoulder.x,
      leftShoulder.y - rightShoulder.y,
    );
    if (!Number.isFinite(shoulderWidth) || shoulderWidth < MIN_SHOULDER_WIDTH) {
      return [];
    }

    const rawDtMs =
      this.lastTimestampMs === null ? 0 : timestampMs - this.lastTimestampMs;
    const isTrackingGap =
      this.hasPauseBreak ||
      (this.lastTimestampMs !== null && rawDtMs > this.maxFrameGapMs);

    this.lastTimestampMs = timestampMs;
    this.hasPauseBreak = false;

    if (isTrackingGap) {
      clearTransientArmTracking(this.leftArm);
      clearTransientArmTracking(this.rightArm);
      this.headSamples = [];
    }

    const dtMs = isTrackingGap ? 0 : rawDtMs;
    if (dtMs > 0) {
      this.activeElapsedMs += dtMs;
      this.evaluatedHandSlotMs += 2 * dtMs;
    }

    const activeNowMs = this.activeElapsedMs;
    const shoulderMidX = (leftShoulder.x + rightShoulder.x) / 2;
    const shoulderMidY = (leftShoulder.y + rightShoulder.y) / 2;
    const chinY = nose.y + (shoulderMidY - nose.y) * 0.45;

    const candidates: CoachingCue[] = [];

    // 1. Punch detection for left and right sides
    const leftPunch = this.updateArmPunch(
      'left',
      this.leftArm,
      leftShoulder,
      leftElbow,
      leftWrist,
      shoulderWidth,
      timestampMs,
      activeNowMs,
      dtMs,
    );
    if (leftPunch) {
      this.leftPunches += 1;
      this.punchEvents.push(leftPunch);
      this.punchActiveOffsetsMs.push(activeNowMs);
      this.lastActivityActiveOffsetMs = activeNowMs;
      this.lullActive = false;
    }

    const rightPunch = this.updateArmPunch(
      'right',
      this.rightArm,
      rightShoulder,
      rightElbow,
      rightWrist,
      shoulderWidth,
      timestampMs,
      activeNowMs,
      dtMs,
    );
    if (rightPunch) {
      this.rightPunches += 1;
      this.punchEvents.push(rightPunch);
      this.punchActiveOffsetsMs.push(activeNowMs);
      this.lastActivityActiveOffsetMs = activeNowMs;
      this.lullActive = false;
    }

    // 2. Guard discipline (non-punching hand dropping below chin/shoulder threshold)
    const leftGuardCue = this.updateArmGuard(
      'left',
      this.leftArm,
      leftShoulder,
      leftWrist,
      chinY,
      shoulderWidth,
      timestampMs,
      activeNowMs,
      dtMs,
    );
    if (leftGuardCue) {
      candidates.push(leftGuardCue);
    }

    const rightGuardCue = this.updateArmGuard(
      'right',
      this.rightArm,
      rightShoulder,
      rightWrist,
      chinY,
      shoulderWidth,
      timestampMs,
      activeNowMs,
      dtMs,
    );
    if (rightGuardCue) {
      candidates.push(rightGuardCue);
    }

    // 3. Lull detection (5+ s active time without a punch)
    const inactivityMs = activeNowMs - this.lastActivityActiveOffsetMs;
    if (inactivityMs >= this.lullThresholdMs) {
      this.longestLullSeconds = Math.max(
        this.longestLullSeconds,
        inactivityMs / 1000,
      );
      if (!this.lullActive) {
        this.lullActive = true;
        this.lullCount += 1;
      }
      candidates.push(
        this.createCue(
          'lull',
          'medium',
          'Keep working — snap your jab to break the lull.',
          timestampMs,
          'inactivity_lull',
        ),
      );
    }

    // 4. Rolling head movement variance (measured in active time)
    const normNoseX = (nose.x - shoulderMidX) / shoulderWidth;
    const normNoseY = (nose.y - shoulderMidY) / shoulderWidth;
    this.headSamples.push({
      activeOffsetMs: activeNowMs,
      normX: normNoseX,
      normY: normNoseY,
    });
    const windowCutoff = activeNowMs - this.headWindowMs;
    while (
      this.headSamples.length > 0 &&
      this.headSamples[0].activeOffsetMs < windowCutoff
    ) {
      this.headSamples.shift();
    }

    const windowSpanMs =
      this.headSamples.length >= 2
        ? this.headSamples[this.headSamples.length - 1].activeOffsetMs -
          this.headSamples[0].activeOffsetMs
        : 0;

    if (
      this.headSamples.length >= HEAD_MIN_SAMPLES &&
      windowSpanMs >= HEAD_MIN_WINDOW_SPAN_MS
    ) {
      let sumX = 0;
      let sumY = 0;
      for (const sample of this.headSamples) {
        sumX += sample.normX;
        sumY += sample.normY;
      }
      const meanX = sumX / this.headSamples.length;
      const meanY = sumY / this.headSamples.length;

      let sqX = 0;
      let sqY = 0;
      for (const sample of this.headSamples) {
        sqX += (sample.normX - meanX) ** 2;
        sqY += (sample.normY - meanY) ** 2;
      }
      const variance = (sqX + sqY) / this.headSamples.length;
      this.latestHeadVariance = variance;
      this.headVarianceSum += variance;
      this.headVarianceObservations += 1;

      if (
        classifyHeadMovement(variance) === 'low' &&
        Math.abs(meanX) <= HEAD_CENTER_LINE_OFFSET
      ) {
        candidates.push(
          this.createCue(
            'head_movement',
            'medium',
            'Move your head off the center line after punching.',
            timestampMs,
            'static_head',
          ),
        );
      }
    }

    // 5. Positive reinforcement cue for sustained crisp pace + high guard discipline
    if (
      activeNowMs >= POSITIVE_WINDOW_MS &&
      !this.leftArm.dropActive &&
      !this.rightArm.dropActive
    ) {
      const recentCutoff = activeNowMs - POSITIVE_WINDOW_MS;
      let recentPunches = 0;
      for (let i = this.punchActiveOffsetsMs.length - 1; i >= 0; i -= 1) {
        if (this.punchActiveOffsetsMs[i] >= recentCutoff) {
          recentPunches += 1;
        } else {
          break;
        }
      }
      const guardDiscipline = this.computeGuardDisciplinePercent();
      if (
        recentPunches >= POSITIVE_MIN_RECENT_PUNCHES &&
        guardDiscipline >= POSITIVE_MIN_GUARD_DISCIPLINE
      ) {
        candidates.push(
          this.createCue(
            'positive',
            'low',
            'Sharp output and tight guard — keep that rhythm!',
            timestampMs,
            'good_rhythm',
          ),
        );
      }
    }

    return candidates;
  }

  private updateArmPunch(
    side: PunchSide,
    arm: ArmTrackingState,
    shoulder: PoseLandmark,
    elbow: PoseLandmark,
    wrist: PoseLandmark,
    shoulderWidth: number,
    timestampMs: number,
    activeNowMs: number,
    dtMs: number,
  ): PunchEvent | null {
    const reachRatio = distance3D(shoulder, wrist) / shoulderWidth;
    const elbowAngleDeg = computeElbowAngleDeg(shoulder, elbow, wrist);

    let speedNorm = 0;
    if (arm.lastWrist !== null && dtMs > 0) {
      const dist = distance3D(wrist, arm.lastWrist);
      speedNorm = dist / shoulderWidth / (dtMs / 1000);
    }
    arm.lastWrist = { ...wrist };

    if (arm.phase === 'extended') {
      if (
        reachRatio <= PUNCH_RETRACT_REACH_RATIO ||
        elbowAngleDeg <= PUNCH_RETRACT_ELBOW_ANGLE_DEG
      ) {
        arm.phase = 'retracted';
      }
      return null;
    }

    const refractoryElapsed =
      arm.lastPunchActiveOffsetMs === null ||
      activeNowMs - arm.lastPunchActiveOffsetMs >= PUNCH_REFRACTORY_MS;

    if (
      refractoryElapsed &&
      reachRatio >= PUNCH_EXTEND_REACH_RATIO &&
      elbowAngleDeg >= PUNCH_MIN_ELBOW_ANGLE_DEG &&
      speedNorm >= PUNCH_MIN_SPEED_NORM
    ) {
      arm.phase = 'extended';
      arm.lastPunchActiveOffsetMs = activeNowMs;
      return {
        timestampMs,
        side,
        peakVelocity: roundMetric(speedNorm, 2),
      };
    }

    return null;
  }

  private updateArmGuard(
    side: PunchSide,
    arm: ArmTrackingState,
    shoulder: PoseLandmark,
    wrist: PoseLandmark,
    chinY: number,
    shoulderWidth: number,
    timestampMs: number,
    activeNowMs: number,
    dtMs: number,
  ): CoachingCue | null {
    const recentlyPunched =
      arm.lastPunchActiveOffsetMs !== null &&
      activeNowMs - arm.lastPunchActiveOffsetMs <= PUNCH_GUARD_GRACE_MS;

    if (arm.phase === 'extended' || recentlyPunched) {
      arm.dropCandidateActiveStartMs = null;
      arm.dropActive = false;
      arm.activeDropEventIndex = null;
      arm.dropCountedInDisciplineMs = 0;
      return null;
    }

    const guardThresholdY = Math.max(
      chinY + 0.12 * shoulderWidth,
      shoulder.y + 0.05 * shoulderWidth,
    );
    const isDropped = wrist.y > guardThresholdY;

    if (!isDropped) {
      arm.dropCandidateActiveStartMs = null;
      arm.dropActive = false;
      arm.activeDropEventIndex = null;
      arm.dropCountedInDisciplineMs = 0;
      return null;
    }

    if (arm.dropCandidateActiveStartMs === null) {
      arm.dropCandidateActiveStartMs = activeNowMs;
      arm.dropCountedInDisciplineMs = 0;
      return null;
    }

    const dropDurationMs = activeNowMs - arm.dropCandidateActiveStartMs;
    if (dropDurationMs < this.guardDropDebounceMs) {
      return null;
    }

    const severity = roundMetric((wrist.y - guardThresholdY) / shoulderWidth, 3);

    if (!arm.dropActive) {
      arm.dropActive = true;
      const event: GuardDropEvent = {
        timestampMs,
        side,
        durationMs: dropDurationMs,
        severity,
      };
      this.guardDropEvents.push(event);
      arm.activeDropEventIndex = this.guardDropEvents.length - 1;
      if (side === 'left') {
        this.leftGuardDropCount += 1;
      } else {
        this.rightGuardDropCount += 1;
      }

      const onsetAccounted = Math.min(
        dropDurationMs,
        this.evaluatedHandSlotMs / 2 - arm.dropCountedInDisciplineMs,
      );
      if (onsetAccounted > 0) {
        this.droppedHandSlotMs += onsetAccounted;
        arm.dropCountedInDisciplineMs += onsetAccounted;
      }
    } else {
      if (arm.activeDropEventIndex !== null) {
        const existing = this.guardDropEvents[arm.activeDropEventIndex];
        existing.durationMs = dropDurationMs;
        if (existing.severity === undefined || severity > existing.severity) {
          existing.severity = severity;
        }
      }
      if (dtMs > 0) {
        this.droppedHandSlotMs += dtMs;
        arm.dropCountedInDisciplineMs += dtMs;
      }
    }

    const handLabel = side === 'left' ? 'left' : 'right';
    return this.createCue(
      'guard',
      'high',
      `Bring your ${handLabel} hand back up to protect your chin!`,
      timestampMs,
      side === 'left' ? 'left_guard_drop' : 'right_guard_drop',
    );
  }

  private computeGuardDisciplinePercent(): number {
    if (this.evaluatedHandSlotMs <= 0) {
      return 100;
    }
    const clampedDropped = Math.min(
      this.evaluatedHandSlotMs,
      Math.max(0, this.droppedHandSlotMs),
    );
    const ratio = 1 - clampedDropped / this.evaluatedHandSlotMs;
    return roundMetric(Math.max(0, Math.min(100, ratio * 100)), 1);
  }

  private createCue(
    category: CoachingCue['category'],
    priority: CoachingCue['priority'],
    text: string,
    timestampMs: number,
    issueKey: string,
  ): CoachingCue {
    this.cueSequence += 1;
    return {
      id: `${issueKey}-${this.cueSequence}`,
      category,
      priority,
      text,
      timestampMs,
      issueKey,
    };
  }

  /**
   * Produces a clean, JSON-serializable `RoundTelemetry` snapshot for live HUD or Loop 2 summary.
   */
  getTelemetry(elapsedActiveMs?: number): RoundTelemetry {
    const rawElapsedMs =
      typeof elapsedActiveMs === 'number' &&
      Number.isFinite(elapsedActiveMs) &&
      elapsedActiveMs >= 0
        ? elapsedActiveMs
        : this.activeElapsedMs;

    const hasMeasurableElapsed = rawElapsedMs >= MIN_EFFECTIVE_ELAPSED_MS;
    const elapsedSeconds = hasMeasurableElapsed
      ? roundMetric(rawElapsedMs / 1000, 2)
      : 0;
    const totalPunches = this.leftPunches + this.rightPunches;
    const punchesPerMinute = hasMeasurableElapsed
      ? roundMetric((totalPunches * 60_000) / rawElapsedMs, 1)
      : 0;

    let earlyHalfPpm = 0;
    let lateHalfPpm = 0;
    let paceDropOffPercent = 0;

    if (hasMeasurableElapsed) {
      const midpointMs = rawElapsedMs / 2;
      let earlyCount = 0;
      let lateCount = 0;
      for (const punchActiveOffset of this.punchActiveOffsetsMs) {
        if (punchActiveOffset < midpointMs) {
          earlyCount += 1;
        } else {
          lateCount += 1;
        }
      }
      const halfMinutes = rawElapsedMs / 120_000;
      if (halfMinutes > 0 && Number.isFinite(halfMinutes)) {
        earlyHalfPpm = roundMetric(earlyCount / halfMinutes, 1);
        lateHalfPpm = roundMetric(lateCount / halfMinutes, 1);
        if (earlyHalfPpm > 0 && lateHalfPpm < earlyHalfPpm) {
          paceDropOffPercent = roundMetric(
            ((earlyHalfPpm - lateHalfPpm) / earlyHalfPpm) * 100,
            1,
          );
        }
      }
    }

    const headMovementVariance =
      this.headVarianceObservations > 0
        ? roundMetric(
            this.headVarianceSum / this.headVarianceObservations,
            5,
          )
        : roundMetric(this.latestHeadVariance, 5);

    return {
      roundDurationSeconds: this.roundDurationSeconds,
      elapsedSeconds,
      totalPunches,
      leftPunches: this.leftPunches,
      rightPunches: this.rightPunches,
      punchEvents: this.punchEvents.map((event) => ({ ...event })),
      punchesPerMinute,
      earlyHalfPpm,
      lateHalfPpm,
      paceDropOffPercent,
      guardDisciplinePercent: this.computeGuardDisciplinePercent(),
      guardDropCount: this.leftGuardDropCount + this.rightGuardDropCount,
      leftGuardDropCount: this.leftGuardDropCount,
      rightGuardDropCount: this.rightGuardDropCount,
      guardDropEvents: this.guardDropEvents.map((event) => ({ ...event })),
      lullCount: this.lullCount,
      longestLullSeconds: roundMetric(this.longestLullSeconds, 1),
      headMovementVariance,
      headMovementRating: classifyHeadMovement(headMovementVariance),
      cuesDelivered: this.cuesDelivered.map((cue) => ({ ...cue })),
    };
  }
}
