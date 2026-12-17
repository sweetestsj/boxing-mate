import {
  POSE_LANDMARK,
  normalizeRoundDurationSeconds,
  type AnalyzerFrameResult,
  type BoxingStance,
  type CoachingCue,
  type DominantGuardDropSide,
  type FootworkLiveState,
  type FootworkRating,
  type GuardDropEvent,
  type HeadMovementRating,
  type PoseFrame,
  type PoseLandmark,
  type PunchEvent,
  type PunchSide,
  type RoundDurationSeconds,
  type RoundKeyMoment,
  type RoundTelemetry,
} from './types.js';

export type { AnalyzerFrameResult, FootworkLiveState };

export const DEFAULT_GUARD_DROP_DEBOUNCE_MS = 450;
export const DEFAULT_CROSSED_FEET_DEBOUNCE_MS = 400;
export const DEFAULT_LULL_THRESHOLD_MS = 5000;
export const DEFAULT_HEAD_WINDOW_MS = 3000;
export const DEFAULT_FOOTWORK_WINDOW_MS = 4500;
export const DEFAULT_MIN_VISIBILITY = 0.45;
export const DEFAULT_MAX_FRAME_GAP_MS = 1500;

export const COMBO_GAP_MS = 900;
export const GUARD_DROP_PUNCHING_WINDOW_MS = 650;
export const POST_COMBO_HEAD_WINDOW_MS = 800;
export const SINGLE_SHOT_CUE_STREAK = 4;
export const MAX_KEY_MOMENTS = 6;
export const MAX_TELEMETRY_PPM = 10_000;

const MIN_EFFECTIVE_ELAPSED_MS = 1;
const MIN_SHOULDER_WIDTH = 0.03;
const PUNCH_EXTEND_REACH_RATIO = 1.05;
const PUNCH_RETRACT_REACH_RATIO = 0.90;
const PUNCH_MIN_ELBOW_ANGLE_DEG = 122;
const PUNCH_RETRACT_ELBOW_ANGLE_DEG = 105;
const PUNCH_MIN_SPEED_NORM = 1.35;
const PUNCH_FORWARD_EXTEND_Z_RATIO = 0.18;
const PUNCH_FORWARD_RETRACT_Z_RATIO = 0.10;
const PUNCH_FORWARD_MIN_SPEED_NORM = 1.2;
const PUNCH_FORWARD_MIN_ELBOW_ANGLE_DEG = 100;
const PUNCH_FORWARD_RETRACT_ELBOW_ANGLE_DEG = 95;
const PUNCH_REFRACTORY_MS = 180;
const PUNCH_GUARD_GRACE_MS = 250;

const GUARD_DROP_CHIN_OFFSET_RATIO = 0.24;
const GUARD_DROP_SHOULDER_OFFSET_RATIO = 0.16;

const HAND_IMBALANCE_MIN_PUNCHES = 6;
const HAND_IMBALANCE_WINDOW = 8;
const HAND_IMBALANCE_NUMERATOR = 4;
const HAND_IMBALANCE_DENOMINATOR = 5;

const HEAD_LOW_VARIANCE_THRESHOLD = 0.0025;
const HEAD_HIGH_VARIANCE_THRESHOLD = 0.015;
const HEAD_MIN_WINDOW_SPAN_MS = 2000;
const HEAD_MIN_SAMPLES = 5;
const HEAD_CENTER_LINE_OFFSET = 0.18;
const POST_COMBO_HEAD_DISP_THRESHOLD = 0.10;
const POST_COMBO_HEAD_EXCURSION_THRESHOLD = 0.12;
const POST_COMBO_CUE_WINDOW_MS = 3000;
const LATE_ROUND_START_FRACTION = 0.7;

const FOOTWORK_MIN_SAMPLES = 5;
const FOOTWORK_MIN_TRACKED_FRAMES = 5;
const FOOTWORK_MIN_TRACKED_PERCENT = 15;
const FOOTWORK_UNTRACKED_RESET_GAP_MS = 500;
const NARROW_BASE_SPREAD_RATIO = 0.35;
const CROSSOVER_SPREAD_RATIO = -0.05;
const FLAT_FOOTED_VARIANCE_THRESHOLD = 0.0015;
const FLAT_FOOTED_RECOVERY_THRESHOLD = 0.0022;
const SHARP_FOOTWORK_VARIANCE_THRESHOLD = 0.008;
const FLAT_FOOTED_EPISODE_COOLDOWN_MS = 8000;
const STANCE_Z_STAGGER_RATIO = 0.12;
const STANCE_MIN_STAGGERED_FRAMES = 3;
const STANCE_MIN_STAGGER_RATIO = 0.25;
const STANCE_DOMINANCE_THRESHOLD = 0.75;

const POSITIVE_WINDOW_MS = 8000;
const POSITIVE_MIN_RECENT_PUNCHES = 4;
const POSITIVE_MIN_GUARD_DISCIPLINE = 85;

export interface BoxingAnalyzerOptions {
  roundDurationSeconds?: RoundDurationSeconds;
  guardDropDebounceMs?: number;
  crossedFeetDebounceMs?: number;
  lullThresholdMs?: number;
  headWindowMs?: number;
  footworkWindowMs?: number;
  minVisibility?: number;
  maxFrameGapMs?: number;
}

interface ArmTrackingState {
  phase: 'retracted' | 'extended';
  extendedMode: 'lateral' | 'forward' | 'both' | null;
  lastWrist: PoseLandmark | null;
  lastPunchActiveOffsetMs: number | null;
  lastPunchSegmentId: number | null;
  dropCandidateActiveStartMs: number | null;
  dropCandidateSegmentId: number | null;
  dropActive: boolean;
  dropActiveWhilePunching: boolean;
  activeDropEventIndex: number | null;
  dropCountedInDisciplineMs: number;
}

interface HeadSample {
  activeOffsetMs: number;
  normX: number;
  normY: number;
}

interface FootworkSample {
  activeOffsetMs: number;
  midX: number;
  midY: number;
  leftX: number;
  leftY: number;
  rightX: number;
  rightY: number;
  shoulderWidth: number;
}

interface CrossedFeetRecord {
  activeOffsetMs: number;
  durationMs: number;
  isCrossover: boolean;
}

interface FlatFootedRecord {
  activeOffsetMs: number;
  durationMs: number;
}

interface PunchRecord {
  activeOffsetMs: number;
  side: PunchSide;
  segmentId: number;
}

interface GuardDropRecord {
  activeOffsetMs: number;
  side: PunchSide;
  durationMs: number;
  whilePunching: boolean;
}

interface LullRecord {
  startActiveMs: number;
  durationMs: number;
}

interface PunchExchangeState {
  startActiveMs: number;
  endActiveMs: number;
  segmentId: number;
  punchCount: number;
  baseNormX: number;
  baseNormY: number;
  movedAfterLastPunch: boolean;
  postFramesCount: number;
  gapInterrupted: boolean;
  finalizedForStreak: boolean;
}

interface CompletedExchange {
  startActiveMs: number;
  endActiveMs: number;
  moved: boolean;
}

function createInitialArmState(): ArmTrackingState {
  return {
    phase: 'retracted',
    extendedMode: null,
    lastWrist: null,
    lastPunchActiveOffsetMs: null,
    lastPunchSegmentId: null,
    dropCandidateActiveStartMs: null,
    dropCandidateSegmentId: null,
    dropActive: false,
    dropActiveWhilePunching: false,
    activeDropEventIndex: null,
    dropCountedInDisciplineMs: 0,
  };
}

function clearTransientArmTracking(arm: ArmTrackingState): void {
  arm.phase = 'retracted';
  arm.extendedMode = null;
  arm.lastWrist = null;
  arm.dropCandidateActiveStartMs = null;
  arm.dropCandidateSegmentId = null;
  arm.dropActive = false;
  arm.dropActiveWhilePunching = false;
  arm.activeDropEventIndex = null;
  arm.dropCountedInDisciplineMs = 0;
}

function resolveDuration(candidate: unknown): RoundDurationSeconds {
  return normalizeRoundDurationSeconds(candidate, 180);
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

function computeFootworkSampleVariance(
  samples: readonly FootworkSample[],
): number {
  if (samples.length < 2) {
    return 0;
  }
  let sumMidX = 0;
  let sumMidY = 0;
  let sumLX = 0;
  let sumLY = 0;
  let sumRX = 0;
  let sumRY = 0;
  let sumShoulder = 0;
  for (const s of samples) {
    sumMidX += s.midX;
    sumMidY += s.midY;
    sumLX += s.leftX;
    sumLY += s.leftY;
    sumRX += s.rightX;
    sumRY += s.rightY;
    sumShoulder += s.shoulderWidth;
  }
  const n = samples.length;
  const meanMidX = sumMidX / n;
  const meanMidY = sumMidY / n;
  const meanLX = sumLX / n;
  const meanLY = sumLY / n;
  const meanRX = sumRX / n;
  const meanRY = sumRY / n;
  const meanShoulder = sumShoulder / n;
  if (!Number.isFinite(meanShoulder) || meanShoulder < MIN_SHOULDER_WIDTH) {
    return 0;
  }
  const normSq = meanShoulder * meanShoulder;
  let sqMid = 0;
  let sqL = 0;
  let sqR = 0;
  for (const s of samples) {
    sqMid += (s.midX - meanMidX) ** 2 + (s.midY - meanMidY) ** 2;
    sqL += (s.leftX - meanLX) ** 2 + (s.leftY - meanLY) ** 2;
    sqR += (s.rightX - meanRX) ** 2 + (s.rightY - meanRY) ** 2;
  }
  const midVar = sqMid / n / normSq;
  const indVar = (sqL + sqR) / (2 * n) / normSq;
  return Math.max(midVar, indVar);
}

function clampPpm(value: number): number {
  const rounded = roundMetric(value, 1);
  if (rounded <= 0) {
    return 0;
  }
  return Math.min(MAX_TELEMETRY_PPM, rounded);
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
  private readonly crossedFeetDebounceMs: number;
  private readonly lullThresholdMs: number;
  private readonly headWindowMs: number;
  private readonly footworkWindowMs: number;
  private readonly minVisibility: number;
  private readonly maxFrameGapMs: number;

  private lastTimestampMs: number | null = null;
  private activeElapsedMs = 0;
  private lastActivityActiveOffsetMs = 0;
  private hasPauseBreak = false;
  private trackingSegmentId = 0;

  private leftArm: ArmTrackingState = createInitialArmState();
  private rightArm: ArmTrackingState = createInitialArmState();

  private punchEvents: PunchEvent[] = [];
  private punchActiveOffsetsMs: number[] = [];
  private punchRecords: PunchRecord[] = [];
  private leftPunches = 0;
  private rightPunches = 0;

  private guardDropEvents: GuardDropEvent[] = [];
  private guardDropRecords: GuardDropRecord[] = [];
  private leftGuardDropCount = 0;
  private rightGuardDropCount = 0;
  private evaluatedHandSlotMs = 0;
  private droppedHandSlotMs = 0;

  private lullActive = false;
  private lullCount = 0;
  private longestLullSeconds = 0;
  private lullRecords: LullRecord[] = [];

  private headSamples: HeadSample[] = [];
  private latestHeadVariance = 0;
  private headVarianceSum = 0;
  private headVarianceObservations = 0;
  private firstStaticHeadOffsetMs: number | null = null;

  private validFrames = 0;
  private footworkTrackedFrames = 0;
  private solidBaseFrames = 0;
  private lastFootworkTrackedActiveMs: number | null = null;
  private crossedCandidateActiveStartMs: number | null = null;
  private crossedCandidateSegmentId: number | null = null;
  private crossedActive = false;
  private crossedFeetCount = 0;
  private crossedEpisodes: CrossedFeetRecord[] = [];
  private footworkSamples: FootworkSample[] = [];
  private footworkVarianceSum = 0;
  private footworkVarianceObservations = 0;
  private latestFootworkVariance = 0;
  private flatFootedActive = false;
  private flatFootedCount = 0;
  private lastFlatFootedEpisodeMs: number | null = null;
  private flatFootedRecords: FlatFootedRecord[] = [];
  private orthodoxFrames = 0;
  private southpawFrames = 0;
  private currentFootworkState: FootworkLiveState = 'untracked';

  private currentExchange: PunchExchangeState | null = null;
  private completedExchanges: CompletedExchange[] = [];
  private consecutiveSingleShots = 0;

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
    this.crossedFeetDebounceMs =
      typeof options?.crossedFeetDebounceMs === 'number' &&
      Number.isFinite(options.crossedFeetDebounceMs) &&
      options.crossedFeetDebounceMs >= 0
        ? options.crossedFeetDebounceMs
        : DEFAULT_CROSSED_FEET_DEBOUNCE_MS;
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
    this.footworkWindowMs =
      typeof options?.footworkWindowMs === 'number' &&
      Number.isFinite(options.footworkWindowMs) &&
      options.footworkWindowMs > 0
        ? options.footworkWindowMs
        : DEFAULT_FOOTWORK_WINDOW_MS;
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

  private flushFootworkSampleSegment(): void {
    if (this.footworkSamples.length < 2) {
      return;
    }
    const spanMs =
      this.footworkSamples[this.footworkSamples.length - 1].activeOffsetMs -
      this.footworkSamples[0].activeOffsetMs;
    const segVar = computeFootworkSampleVariance(this.footworkSamples);
    this.latestFootworkVariance = segVar;
    if (this.footworkSamples.length >= 3 || spanMs >= 500) {
      this.footworkVarianceSum += segVar;
      this.footworkVarianceObservations += 1;
    }
  }

  private clearTransientFootworkTracking(): void {
    this.flushFootworkSampleSegment();
    this.crossedCandidateActiveStartMs = null;
    this.crossedCandidateSegmentId = null;
    this.crossedActive = false;
    this.footworkSamples = [];
    this.flatFootedActive = false;
  }

  /**
   * Signals an explicit pause / tracking break so the next resumed frame does not
   * bridge transient guard drops, velocity spikes, combos, footwork windows, or rolling head samples across the pause.
   */
  notifyPause(): void {
    this.hasPauseBreak = true;
    clearTransientArmTracking(this.leftArm);
    clearTransientArmTracking(this.rightArm);
    this.headSamples = [];
    this.clearTransientFootworkTracking();
    if (this.currentExchange) {
      if (
        this.currentExchange.movedAfterLastPunch ||
        this.activeElapsedMs - this.currentExchange.endActiveMs >=
          POST_COMBO_HEAD_WINDOW_MS
      ) {
        this.finalizeExchange(this.currentExchange, this.activeElapsedMs);
        this.currentExchange = null;
      } else {
        this.currentExchange.gapInterrupted = true;
      }
    }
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
    this.trackingSegmentId = 0;
    this.leftArm = createInitialArmState();
    this.rightArm = createInitialArmState();
    this.punchEvents = [];
    this.punchActiveOffsetsMs = [];
    this.punchRecords = [];
    this.leftPunches = 0;
    this.rightPunches = 0;
    this.guardDropEvents = [];
    this.guardDropRecords = [];
    this.leftGuardDropCount = 0;
    this.rightGuardDropCount = 0;
    this.evaluatedHandSlotMs = 0;
    this.droppedHandSlotMs = 0;
    this.lullActive = false;
    this.lullCount = 0;
    this.longestLullSeconds = 0;
    this.lullRecords = [];
    this.headSamples = [];
    this.latestHeadVariance = 0;
    this.headVarianceSum = 0;
    this.headVarianceObservations = 0;
    this.firstStaticHeadOffsetMs = null;
    this.validFrames = 0;
    this.footworkTrackedFrames = 0;
    this.solidBaseFrames = 0;
    this.lastFootworkTrackedActiveMs = null;
    this.crossedCandidateActiveStartMs = null;
    this.crossedCandidateSegmentId = null;
    this.crossedActive = false;
    this.crossedFeetCount = 0;
    this.crossedEpisodes = [];
    this.footworkSamples = [];
    this.footworkVarianceSum = 0;
    this.footworkVarianceObservations = 0;
    this.latestFootworkVariance = 0;
    this.flatFootedActive = false;
    this.flatFootedCount = 0;
    this.lastFlatFootedEpisodeMs = null;
    this.flatFootedRecords = [];
    this.orthodoxFrames = 0;
    this.southpawFrames = 0;
    this.currentFootworkState = 'untracked';
    this.currentExchange = null;
    this.completedExchanges = [];
    this.consecutiveSingleShots = 0;
    this.cuesDelivered = [];
    this.cueSequence = 0;
  }

  /**
   * Returns the most recent live footwork HUD state.
   */
  getFootworkState(): FootworkLiveState {
    return this.currentFootworkState;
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
    return this.analyzeFrame(frame).cues;
  }

  /**
   * Processes one `PoseFrame` and returns candidate cues alongside live footwork & stance status.
   */
  analyzeFrame(frame: PoseFrame): AnalyzerFrameResult {
    const ignored = (): AnalyzerFrameResult => ({
      cues: [],
      footworkState: this.currentFootworkState,
      detectedStance: this.computeDetectedStance(),
    });

    if (
      !frame ||
      typeof frame !== 'object' ||
      !Number.isFinite(frame.timestampMs) ||
      frame.timestampMs < 0 ||
      !Array.isArray(frame.landmarks)
    ) {
      return ignored();
    }

    const timestampMs = frame.timestampMs;
    if (this.lastTimestampMs !== null && timestampMs <= this.lastTimestampMs) {
      return ignored();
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
      return ignored();
    }

    const shoulderWidth = Math.hypot(
      leftShoulder.x - rightShoulder.x,
      leftShoulder.y - rightShoulder.y,
    );
    if (!Number.isFinite(shoulderWidth) || shoulderWidth < MIN_SHOULDER_WIDTH) {
      return ignored();
    }

    const rawDtMs =
      this.lastTimestampMs === null ? 0 : timestampMs - this.lastTimestampMs;
    const isTrackingGap =
      this.hasPauseBreak ||
      (this.lastTimestampMs !== null && rawDtMs > this.maxFrameGapMs);

    this.lastTimestampMs = timestampMs;
    this.hasPauseBreak = false;
    this.validFrames += 1;

    if (isTrackingGap) {
      this.trackingSegmentId += 1;
      clearTransientArmTracking(this.leftArm);
      clearTransientArmTracking(this.rightArm);
      this.headSamples = [];
      this.clearTransientFootworkTracking();
      if (this.currentExchange) {
        if (
          !this.currentExchange.movedAfterLastPunch &&
          this.activeElapsedMs - this.currentExchange.endActiveMs <
            POST_COMBO_HEAD_WINDOW_MS
        ) {
          this.currentExchange.gapInterrupted = true;
        }
        this.finalizeExchange(this.currentExchange, this.activeElapsedMs);
        this.currentExchange = null;
      }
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
    const normNoseX = (nose.x - shoulderMidX) / shoulderWidth;
    const normNoseY = (nose.y - shoulderMidY) / shoulderWidth;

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
      this.punchRecords.push({
        activeOffsetMs: activeNowMs,
        side: 'left',
        segmentId: this.trackingSegmentId,
      });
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
      this.punchRecords.push({
        activeOffsetMs: activeNowMs,
        side: 'right',
        segmentId: this.trackingSegmentId,
      });
      this.lastActivityActiveOffsetMs = activeNowMs;
      this.lullActive = false;
    }

    const punchesThisFrame = (leftPunch ? 1 : 0) + (rightPunch ? 1 : 0);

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
        this.lullRecords.push({
          startActiveMs: this.lastActivityActiveOffsetMs,
          durationMs: inactivityMs,
        });
      } else if (this.lullRecords.length > 0) {
        this.lullRecords[this.lullRecords.length - 1].durationMs = inactivityMs;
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

    // 3b. Combo/single-shot exchange tracking & post-combo head exit detection
    if (punchesThisFrame > 0) {
      if (
        this.currentExchange &&
        !this.currentExchange.gapInterrupted &&
        this.currentExchange.segmentId === this.trackingSegmentId &&
        activeNowMs - this.currentExchange.endActiveMs <= COMBO_GAP_MS
      ) {
        this.currentExchange.endActiveMs = activeNowMs;
        this.currentExchange.punchCount += punchesThisFrame;
        this.currentExchange.baseNormX = normNoseX;
        this.currentExchange.baseNormY = normNoseY;
        this.currentExchange.movedAfterLastPunch = false;
        this.currentExchange.postFramesCount = 0;
      } else {
        if (this.currentExchange) {
          this.finalizeExchange(this.currentExchange, activeNowMs);
        }
        this.currentExchange = {
          startActiveMs: activeNowMs,
          endActiveMs: activeNowMs,
          segmentId: this.trackingSegmentId,
          punchCount: punchesThisFrame,
          baseNormX: normNoseX,
          baseNormY: normNoseY,
          movedAfterLastPunch: false,
          postFramesCount: 0,
          gapInterrupted: false,
          finalizedForStreak: false,
        };
      }
      if (this.currentExchange.punchCount >= 3) {
        candidates.push(
          this.createCue(
            'positive',
            'medium',
            `Crisp ${this.currentExchange.punchCount}-punch flurry — now slip off the line!`,
            timestampMs,
            'combo_flurry',
          ),
        );
      }
    } else if (
      this.currentExchange &&
      !this.currentExchange.gapInterrupted &&
      this.currentExchange.segmentId === this.trackingSegmentId
    ) {
      const sinceLastPunchMs = activeNowMs - this.currentExchange.endActiveMs;
      this.currentExchange.postFramesCount += 1;

      if (sinceLastPunchMs <= POST_COMBO_HEAD_WINDOW_MS) {
        const disp = Math.hypot(
          normNoseX - this.currentExchange.baseNormX,
          normNoseY - this.currentExchange.baseNormY,
        );
        if (
          disp >= POST_COMBO_HEAD_DISP_THRESHOLD ||
          Math.abs(normNoseX) >= POST_COMBO_HEAD_EXCURSION_THRESHOLD
        ) {
          this.currentExchange.movedAfterLastPunch = true;
        }
      }

      if (
        sinceLastPunchMs > COMBO_GAP_MS &&
        !this.currentExchange.finalizedForStreak
      ) {
        this.updateSingleShotStreak(this.currentExchange);
      }

      if (
        this.consecutiveSingleShots >= SINGLE_SHOT_CUE_STREAK &&
        sinceLastPunchMs > COMBO_GAP_MS &&
        inactivityMs < this.lullThresholdMs
      ) {
        candidates.push(
          this.createCue(
            'lull',
            'high',
            'Chain your punches — follow that jab with a 1-2 or 1-2-3!',
            timestampMs,
            'single_shots',
          ),
        );
      }

      if (
        sinceLastPunchMs >= POST_COMBO_HEAD_WINDOW_MS &&
        sinceLastPunchMs <= POST_COMBO_CUE_WINDOW_MS &&
        !this.currentExchange.movedAfterLastPunch &&
        this.currentExchange.postFramesCount >= 2 &&
        Math.abs(normNoseX) <= HEAD_CENTER_LINE_OFFSET
      ) {
        candidates.push(
          this.createCue(
            'head_movement',
            'high',
            'Slip or roll off the center line right after your combo!',
            timestampMs,
            'post_combo_head',
          ),
        );
      }
    }

    // 3c. Hand imbalance observation (one hand >= 80% of last 8 punches once >= 6 punches thrown)
    const totalPunchesSoFar = this.leftPunches + this.rightPunches;
    if (
      totalPunchesSoFar >= HAND_IMBALANCE_MIN_PUNCHES &&
      inactivityMs < this.lullThresholdMs
    ) {
      const recentWindow = this.punchRecords.slice(-HAND_IMBALANCE_WINDOW);
      const windowCount = recentWindow.length;
      if (windowCount > 0) {
        let windowLeft = 0;
        let windowRight = 0;
        for (const rec of recentWindow) {
          if (rec.side === 'left') {
            windowLeft += 1;
          } else {
            windowRight += 1;
          }
        }
        if (
          windowLeft * HAND_IMBALANCE_DENOMINATOR >=
          windowCount * HAND_IMBALANCE_NUMERATOR
        ) {
          candidates.push(
            this.createCue(
              'lull',
              'medium',
              'All lefts right now — follow your jab with the right cross!',
              timestampMs,
              'left_heavy',
            ),
          );
        } else if (
          windowRight * HAND_IMBALANCE_DENOMINATOR >=
          windowCount * HAND_IMBALANCE_NUMERATOR
        ) {
          candidates.push(
            this.createCue(
              'lull',
              'medium',
              'Loading up the right — establish your left jab first!',
              timestampMs,
              'right_heavy',
            ),
          );
        }
      }
    }

    // 4. Rolling head movement variance (measured in active time)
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
        if (this.firstStaticHeadOffsetMs === null) {
          this.firstStaticHeadOffsetMs = activeNowMs;
        }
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

    // 5. Footwork & stance base analysis (strictly gated on ankle visibility)
    const footworkCues = this.updateFootwork(
      landmarks,
      leftShoulder,
      rightShoulder,
      shoulderMidY,
      shoulderWidth,
      timestampMs,
      activeNowMs,
    );
    for (const fc of footworkCues) {
      candidates.push(fc);
    }

    // 6. Positive reinforcement cue for sustained crisp pace + high guard discipline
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

    return {
      cues: candidates,
      footworkState: this.currentFootworkState,
      detectedStance: this.computeDetectedStance(),
    };
  }

  private updateFootwork(
    landmarks: readonly PoseLandmark[],
    leftShoulder: PoseLandmark,
    rightShoulder: PoseLandmark,
    shoulderMidY: number,
    shoulderWidth: number,
    timestampMs: number,
    activeNowMs: number,
  ): CoachingCue[] {
    const leftAnkle = landmarks[POSE_LANDMARK.LEFT_ANKLE];
    const rightAnkle = landmarks[POSE_LANDMARK.RIGHT_ANKLE];

    const anklesVisible =
      isValidLandmark(leftAnkle, this.minVisibility) &&
      isValidLandmark(rightAnkle, this.minVisibility) &&
      leftAnkle.y > shoulderMidY + 0.15 * shoulderWidth &&
      rightAnkle.y > shoulderMidY + 0.15 * shoulderWidth;

    if (!anklesVisible) {
      this.crossedCandidateActiveStartMs = null;
      this.crossedCandidateSegmentId = null;
      this.crossedActive = false;
      this.flatFootedActive = false;
      if (
        this.lastFootworkTrackedActiveMs !== null &&
        activeNowMs - this.lastFootworkTrackedActiveMs >
          FOOTWORK_UNTRACKED_RESET_GAP_MS
      ) {
        this.flushFootworkSampleSegment();
        this.footworkSamples = [];
      }
      this.currentFootworkState = 'untracked';
      return [];
    }

    this.footworkTrackedFrames += 1;
    this.lastFootworkTrackedActiveMs = activeNowMs;
    const cues: CoachingCue[] = [];

    // 1. Stance base & crossover detection
    const leftHip = landmarks[POSE_LANDMARK.LEFT_HIP];
    const rightHip = landmarks[POSE_LANDMARK.RIGHT_HIP];
    const hipsValid =
      isValidLandmark(leftHip, this.minVisibility) &&
      isValidLandmark(rightHip, this.minVisibility) &&
      Math.abs(leftHip.x - rightHip.x) >= 0.05 * shoulderWidth;

    let orientationDx = 0;
    if (hipsValid) {
      orientationDx = leftHip.x - rightHip.x;
    } else if (Math.abs(leftShoulder.x - rightShoulder.x) >= 0.05 * shoulderWidth) {
      orientationDx = leftShoulder.x - rightShoulder.x;
    }

    const ankleSpreadNorm = Math.abs(leftAnkle.x - rightAnkle.x) / shoulderWidth;
    const isCrossover =
      orientationDx !== 0 &&
      ((leftAnkle.x - rightAnkle.x) * Math.sign(orientationDx)) / shoulderWidth <
        CROSSOVER_SPREAD_RATIO;
    const isNarrow = ankleSpreadNorm < NARROW_BASE_SPREAD_RATIO;
    const isUncrossedSolid = !isCrossover && !isNarrow;

    if (isUncrossedSolid) {
      this.solidBaseFrames += 1;
      this.crossedCandidateActiveStartMs = null;
      this.crossedCandidateSegmentId = null;
      this.crossedActive = false;
    } else {
      if (
        this.crossedCandidateActiveStartMs === null ||
        this.crossedCandidateSegmentId !== this.trackingSegmentId
      ) {
        this.crossedCandidateActiveStartMs = activeNowMs;
        this.crossedCandidateSegmentId = this.trackingSegmentId;
      } else {
        const durationMs = activeNowMs - this.crossedCandidateActiveStartMs;
        if (durationMs >= this.crossedFeetDebounceMs) {
          if (!this.crossedActive) {
            this.crossedActive = true;
            this.crossedFeetCount += 1;
            this.crossedEpisodes.push({
              activeOffsetMs: this.crossedCandidateActiveStartMs,
              durationMs,
              isCrossover,
            });
          } else if (this.crossedEpisodes.length > 0) {
            const ep = this.crossedEpisodes[this.crossedEpisodes.length - 1];
            ep.durationMs = durationMs;
            ep.isCrossover = ep.isCrossover || isCrossover;
          }
          cues.push(
            this.createCue(
              'footwork',
              'high',
              'Do not cross your feet—keep a shoulder-width boxing base!',
              timestampMs,
              'crossed_feet',
            ),
          );
        }
      }
    }

    // 2. Stance inference from ankle z-stagger (negative z is closer to camera)
    const deltaZ = leftAnkle.z - rightAnkle.z;
    const zThreshold = STANCE_Z_STAGGER_RATIO * shoulderWidth;
    if (deltaZ < -zThreshold) {
      this.orthodoxFrames += 1;
    } else if (deltaZ > zThreshold) {
      this.southpawFrames += 1;
    }

    // 3. Rolling ankle mobility & flat-footed detection
    this.footworkSamples.push({
      activeOffsetMs: activeNowMs,
      midX: (leftAnkle.x + rightAnkle.x) / 2,
      midY: (leftAnkle.y + rightAnkle.y) / 2,
      leftX: leftAnkle.x,
      leftY: leftAnkle.y,
      rightX: rightAnkle.x,
      rightY: rightAnkle.y,
      shoulderWidth,
    });
    const retentionCutoff = activeNowMs - (this.footworkWindowMs + 500);
    while (
      this.footworkSamples.length > 0 &&
      this.footworkSamples[0].activeOffsetMs < retentionCutoff
    ) {
      this.footworkSamples.shift();
    }

    const windowSpanMs =
      this.footworkSamples.length >= 2
        ? this.footworkSamples[this.footworkSamples.length - 1].activeOffsetMs -
          this.footworkSamples[0].activeOffsetMs
        : 0;

    if (
      this.footworkSamples.length >= FOOTWORK_MIN_SAMPLES &&
      windowSpanMs >= this.footworkWindowMs
    ) {
      const mobilityVariance = computeFootworkSampleVariance(this.footworkSamples);
      this.latestFootworkVariance = mobilityVariance;
      this.footworkVarianceSum += mobilityVariance;
      this.footworkVarianceObservations += 1;

      if (mobilityVariance < FLAT_FOOTED_VARIANCE_THRESHOLD) {
        if (!this.flatFootedActive) {
          this.flatFootedActive = true;
          if (
            this.lastFlatFootedEpisodeMs === null ||
            activeNowMs - this.lastFlatFootedEpisodeMs >=
              FLAT_FOOTED_EPISODE_COOLDOWN_MS
          ) {
            this.flatFootedCount += 1;
            this.lastFlatFootedEpisodeMs = activeNowMs;
            this.flatFootedRecords.push({
              activeOffsetMs: activeNowMs,
              durationMs: windowSpanMs,
            });
          }
        } else if (
          this.flatFootedRecords.length > 0 &&
          this.lastFlatFootedEpisodeMs !== null
        ) {
          const rec = this.flatFootedRecords[this.flatFootedRecords.length - 1];
          rec.durationMs = Math.max(
            rec.durationMs,
            activeNowMs - this.lastFlatFootedEpisodeMs + windowSpanMs,
          );
        }
        cues.push(
          this.createCue(
            'footwork',
            'medium',
            'Stay light on the balls of your feet and keep moving!',
            timestampMs,
            'flat_footed',
          ),
        );
      } else if (mobilityVariance >= FLAT_FOOTED_RECOVERY_THRESHOLD) {
        this.flatFootedActive = false;
      }
    }

    this.currentFootworkState = this.crossedActive
      ? 'crossed'
      : this.flatFootedActive
        ? 'flat'
        : 'balanced';

    return cues;
  }

  private isFootworkTracked(
    footworkTrackedPercent: number = this.computeFootworkTrackedPercent(),
  ): boolean {
    return (
      footworkTrackedPercent >= FOOTWORK_MIN_TRACKED_PERCENT &&
      this.footworkTrackedFrames >= FOOTWORK_MIN_TRACKED_FRAMES
    );
  }

  private computeFootworkTrackedPercent(): number {
    if (this.validFrames <= 0) {
      return 0;
    }
    return roundMetric((this.footworkTrackedFrames / this.validFrames) * 100, 1);
  }

  private computeStanceBalancePercent(
    footworkTrackedPercent: number = this.computeFootworkTrackedPercent(),
  ): number {
    if (!this.isFootworkTracked(footworkTrackedPercent)) {
      return 100;
    }
    return roundMetric(
      Math.max(
        0,
        Math.min(100, (this.solidBaseFrames / this.footworkTrackedFrames) * 100),
      ),
      1,
    );
  }

  private computeFootworkRating(
    footworkTrackedPercent: number,
    stanceBalancePercent: number,
  ): FootworkRating {
    if (!this.isFootworkTracked(footworkTrackedPercent)) {
      return 'untracked';
    }
    let totalVar = this.footworkVarianceSum;
    let totalObs = this.footworkVarianceObservations;
    if (this.footworkSamples.length >= 2) {
      const currentSpanMs =
        this.footworkSamples[this.footworkSamples.length - 1].activeOffsetMs -
        this.footworkSamples[0].activeOffsetMs;
      if (
        currentSpanMs < this.footworkWindowMs &&
        (this.footworkSamples.length >= 3 || currentSpanMs >= 500)
      ) {
        totalVar += computeFootworkSampleVariance(this.footworkSamples);
        totalObs += 1;
      }
    }
    const avgVariance =
      totalObs > 0
        ? totalVar / totalObs
        : this.footworkSamples.length >= 2
          ? computeFootworkSampleVariance(this.footworkSamples)
          : this.latestFootworkVariance;

    if (
      avgVariance < FLAT_FOOTED_VARIANCE_THRESHOLD ||
      (this.flatFootedCount > 0 && avgVariance < FLAT_FOOTED_RECOVERY_THRESHOLD)
    ) {
      return 'flat';
    }
    if (
      avgVariance >= SHARP_FOOTWORK_VARIANCE_THRESHOLD &&
      stanceBalancePercent >= 85
    ) {
      return 'sharp';
    }
    return 'active';
  }

  private computeDetectedStance(
    trackedPercent: number = this.computeFootworkTrackedPercent(),
  ): BoxingStance {
    if (!this.isFootworkTracked(trackedPercent)) {
      return 'unknown';
    }
    const staggeredFrames = this.orthodoxFrames + this.southpawFrames;
    if (
      staggeredFrames < STANCE_MIN_STAGGERED_FRAMES ||
      staggeredFrames / this.footworkTrackedFrames < STANCE_MIN_STAGGER_RATIO
    ) {
      return 'unknown';
    }
    const orthoRatio = this.orthodoxFrames / staggeredFrames;
    const southpawRatio = this.southpawFrames / staggeredFrames;
    if (orthoRatio >= STANCE_DOMINANCE_THRESHOLD) {
      return 'orthodox';
    }
    if (southpawRatio >= STANCE_DOMINANCE_THRESHOLD) {
      return 'southpaw';
    }
    return 'switch';
  }

  private updateSingleShotStreak(exchange: PunchExchangeState): void {
    if (exchange.finalizedForStreak) {
      return;
    }
    exchange.finalizedForStreak = true;
    if (exchange.punchCount === 1) {
      this.consecutiveSingleShots += 1;
    } else {
      this.consecutiveSingleShots = 0;
    }
  }

  private finalizeExchange(
    exchange: PunchExchangeState,
    activeNowMs: number,
  ): void {
    this.updateSingleShotStreak(exchange);
    const elapsedSinceExchange = activeNowMs - exchange.endActiveMs;
    if (
      exchange.movedAfterLastPunch ||
      (!exchange.gapInterrupted &&
        elapsedSinceExchange >= POST_COMBO_HEAD_WINDOW_MS)
    ) {
      this.completedExchanges.push({
        startActiveMs: exchange.startActiveMs,
        endActiveMs: exchange.endActiveMs,
        moved: exchange.movedAfterLastPunch,
      });
    }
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
    let forwardZSpeedNorm = 0;
    if (arm.lastWrist !== null && dtMs > 0) {
      const dtSec = dtMs / 1000;
      const dist = distance3D(wrist, arm.lastWrist);
      speedNorm = dist / shoulderWidth / dtSec;
      forwardZSpeedNorm = (arm.lastWrist.z - wrist.z) / shoulderWidth / dtSec;
    }
    arm.lastWrist = { ...wrist };

    if (arm.phase === 'extended') {
      const lateralRetracted =
        reachRatio <= PUNCH_RETRACT_REACH_RATIO ||
        elbowAngleDeg <= PUNCH_RETRACT_ELBOW_ANGLE_DEG;
      const forwardRetracted =
        wrist.z >= shoulder.z - PUNCH_FORWARD_RETRACT_Z_RATIO * shoulderWidth ||
        (reachRatio <= PUNCH_RETRACT_REACH_RATIO &&
          elbowAngleDeg <= PUNCH_FORWARD_RETRACT_ELBOW_ANGLE_DEG);

      const shouldRetract =
        arm.extendedMode === 'lateral'
          ? lateralRetracted
          : arm.extendedMode === 'forward'
            ? forwardRetracted
            : lateralRetracted && forwardRetracted;

      if (shouldRetract) {
        arm.phase = 'retracted';
        arm.extendedMode = null;
      }
      return null;
    }

    const refractoryElapsed =
      arm.lastPunchActiveOffsetMs === null ||
      arm.lastPunchSegmentId !== this.trackingSegmentId ||
      activeNowMs - arm.lastPunchActiveOffsetMs >= PUNCH_REFRACTORY_MS;

    const isLateralPunch =
      reachRatio >= PUNCH_EXTEND_REACH_RATIO &&
      elbowAngleDeg >= PUNCH_MIN_ELBOW_ANGLE_DEG &&
      speedNorm >= PUNCH_MIN_SPEED_NORM;
    const isForwardPunch =
      wrist.z < shoulder.z - PUNCH_FORWARD_EXTEND_Z_RATIO * shoulderWidth &&
      forwardZSpeedNorm >= PUNCH_FORWARD_MIN_SPEED_NORM &&
      elbowAngleDeg >= PUNCH_FORWARD_MIN_ELBOW_ANGLE_DEG;

    if (refractoryElapsed && (isLateralPunch || isForwardPunch)) {
      arm.phase = 'extended';
      arm.extendedMode =
        isLateralPunch && isForwardPunch
          ? 'both'
          : isLateralPunch
            ? 'lateral'
            : 'forward';
      arm.lastPunchActiveOffsetMs = activeNowMs;
      arm.lastPunchSegmentId = this.trackingSegmentId;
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
      arm.lastPunchSegmentId === this.trackingSegmentId &&
      activeNowMs - arm.lastPunchActiveOffsetMs <= PUNCH_GUARD_GRACE_MS;

    if (arm.phase === 'extended' || recentlyPunched) {
      arm.dropCandidateActiveStartMs = null;
      arm.dropCandidateSegmentId = null;
      arm.dropActive = false;
      arm.dropActiveWhilePunching = false;
      arm.activeDropEventIndex = null;
      arm.dropCountedInDisciplineMs = 0;
      return null;
    }

    const guardThresholdY = Math.max(
      chinY + GUARD_DROP_CHIN_OFFSET_RATIO * shoulderWidth,
      shoulder.y + GUARD_DROP_SHOULDER_OFFSET_RATIO * shoulderWidth,
    );
    const isDropped = wrist.y > guardThresholdY;

    if (!isDropped) {
      arm.dropCandidateActiveStartMs = null;
      arm.dropCandidateSegmentId = null;
      arm.dropActive = false;
      arm.dropActiveWhilePunching = false;
      arm.activeDropEventIndex = null;
      arm.dropCountedInDisciplineMs = 0;
      return null;
    }

    if (arm.dropCandidateActiveStartMs === null) {
      arm.dropCandidateActiveStartMs = activeNowMs;
      arm.dropCandidateSegmentId = this.trackingSegmentId;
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
      const oppositeArm = side === 'left' ? this.rightArm : this.leftArm;
      const whilePunching =
        oppositeArm.lastPunchActiveOffsetMs !== null &&
        oppositeArm.lastPunchSegmentId === arm.dropCandidateSegmentId &&
        Math.abs(
          arm.dropCandidateActiveStartMs - oppositeArm.lastPunchActiveOffsetMs,
        ) <= GUARD_DROP_PUNCHING_WINDOW_MS;
      arm.dropActiveWhilePunching = whilePunching;

      const event: GuardDropEvent = {
        timestampMs,
        side,
        durationMs: dropDurationMs,
        severity,
      };
      this.guardDropEvents.push(event);
      this.guardDropRecords.push({
        activeOffsetMs: arm.dropCandidateActiveStartMs,
        side,
        durationMs: dropDurationMs,
        whilePunching,
      });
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
        const record = this.guardDropRecords[arm.activeDropEventIndex];
        if (record) {
          record.durationMs = dropDurationMs;
        }
      }
      if (dtMs > 0) {
        this.droppedHandSlotMs += dtMs;
        arm.dropCountedInDisciplineMs += dtMs;
      }
    }

    if (arm.dropActiveWhilePunching) {
      return this.createCue(
        'guard',
        'high',
        side === 'left'
          ? 'Your left hand dropped on that right — glue it to your cheek!'
          : 'Your right hand dropped on that left — glue it to your cheek!',
        timestampMs,
        side === 'left'
          ? 'left_guard_drop_punching'
          : 'right_guard_drop_punching',
      );
    }

    return this.createCue(
      'guard',
      'high',
      side === 'left'
        ? 'Your left hand drifted low — snap it back to your cheek!'
        : 'Your right hand drifted low — glue it to your cheek!',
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
      ? clampPpm((totalPunches * 60_000) / rawElapsedMs)
      : 0;

    let earlyHalfPpm = 0;
    let lateHalfPpm = 0;
    let paceDropOffPercent = 0;
    let openingPacePpm = 0;
    let midPacePpm = 0;
    let finishPacePpm = 0;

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
        earlyHalfPpm = clampPpm(earlyCount / halfMinutes);
        lateHalfPpm = clampPpm(lateCount / halfMinutes);
        if (earlyHalfPpm > 0 && lateHalfPpm < earlyHalfPpm) {
          paceDropOffPercent = roundMetric(
            ((earlyHalfPpm - lateHalfPpm) / earlyHalfPpm) * 100,
            1,
          );
        }
      }

      const firstThirdMs = rawElapsedMs / 3;
      const secondThirdMs = (2 * rawElapsedMs) / 3;
      let openingCount = 0;
      let midCount = 0;
      let finishCount = 0;
      for (const punchActiveOffset of this.punchActiveOffsetsMs) {
        if (punchActiveOffset < firstThirdMs) {
          openingCount += 1;
        } else if (punchActiveOffset < secondThirdMs) {
          midCount += 1;
        } else {
          finishCount += 1;
        }
      }
      const thirdMinutes = rawElapsedMs / 180_000;
      if (thirdMinutes > 0 && Number.isFinite(thirdMinutes)) {
        openingPacePpm = clampPpm(openingCount / thirdMinutes);
        midPacePpm = clampPpm(midCount / thirdMinutes);
        finishPacePpm = clampPpm(finishCount / thirdMinutes);
      }
    }

    // Combo detection (bursts >= 2 punches within 900ms active elapsed time in same segment)
    const bursts: Array<{
      startActiveMs: number;
      left: number;
      right: number;
      count: number;
    }> = [];
    let currentBurst: {
      startActiveMs: number;
      lastActiveMs: number;
      segmentId: number;
      left: number;
      right: number;
      count: number;
    } | null = null;

    for (const rec of this.punchRecords) {
      if (
        currentBurst &&
        rec.segmentId === currentBurst.segmentId &&
        rec.activeOffsetMs - currentBurst.lastActiveMs <= COMBO_GAP_MS
      ) {
        currentBurst.lastActiveMs = rec.activeOffsetMs;
        currentBurst.count += 1;
        if (rec.side === 'left') {
          currentBurst.left += 1;
        } else {
          currentBurst.right += 1;
        }
      } else {
        if (currentBurst) {
          bursts.push({
            startActiveMs: currentBurst.startActiveMs,
            left: currentBurst.left,
            right: currentBurst.right,
            count: currentBurst.count,
          });
        }
        currentBurst = {
          startActiveMs: rec.activeOffsetMs,
          lastActiveMs: rec.activeOffsetMs,
          segmentId: rec.segmentId,
          left: rec.side === 'left' ? 1 : 0,
          right: rec.side === 'right' ? 1 : 0,
          count: 1,
        };
      }
    }
    if (currentBurst) {
      bursts.push({
        startActiveMs: currentBurst.startActiveMs,
        left: currentBurst.left,
        right: currentBurst.right,
        count: currentBurst.count,
      });
    }

    let comboCount = 0;
    let longestCombo = 0;
    let singleShotCount = 0;
    let comboPunchTotal = 0;
    for (const burst of bursts) {
      longestCombo = Math.max(longestCombo, burst.count);
      if (burst.count >= 2) {
        comboCount += 1;
        comboPunchTotal += burst.count;
      } else {
        singleShotCount += 1;
      }
    }

    const singleShotRatio =
      totalPunches > 0 ? roundMetric(singleShotCount / totalPunches, 3) : 0;
    const avgComboLength =
      comboCount > 0 ? roundMetric(comboPunchTotal / comboCount, 1) : 0;

    // Guard drop context
    let guardDropsWhilePunching = 0;
    let guardDropsIdle = 0;
    let lateRoundGuardDrops = 0;
    const lateRoundThresholdMs = rawElapsedMs * LATE_ROUND_START_FRACTION;
    for (const rec of this.guardDropRecords) {
      if (rec.whilePunching) {
        guardDropsWhilePunching += 1;
      } else {
        guardDropsIdle += 1;
      }
      if (hasMeasurableElapsed && rec.activeOffsetMs >= lateRoundThresholdMs) {
        lateRoundGuardDrops += 1;
      }
    }

    const dominantGuardDropSide: DominantGuardDropSide =
      this.leftGuardDropCount === 0 && this.rightGuardDropCount === 0
        ? 'none'
        : this.leftGuardDropCount > this.rightGuardDropCount
          ? 'left'
          : this.rightGuardDropCount > this.leftGuardDropCount
            ? 'right'
            : 'both';

    // Post-combo head movement %
    const effectiveElapsedMs = Math.max(this.activeElapsedMs, rawElapsedMs);
    const evaluatedExchanges: CompletedExchange[] = [...this.completedExchanges];
    if (this.currentExchange) {
      const sinceExchangeMs =
        effectiveElapsedMs - this.currentExchange.endActiveMs;
      if (
        this.currentExchange.movedAfterLastPunch ||
        (!this.currentExchange.gapInterrupted &&
          sinceExchangeMs >= POST_COMBO_HEAD_WINDOW_MS)
      ) {
        evaluatedExchanges.push({
          startActiveMs: this.currentExchange.startActiveMs,
          endActiveMs: this.currentExchange.endActiveMs,
          moved: this.currentExchange.movedAfterLastPunch,
        });
      }
    }

    let movedExchanges = 0;
    for (const ex of evaluatedExchanges) {
      if (ex.moved) {
        movedExchanges += 1;
      }
    }
    const postComboHeadMovementPercent =
      evaluatedExchanges.length > 0
        ? roundMetric((movedExchanges / evaluatedExchanges.length) * 100, 1)
        : 0;

    const headMovementVariance =
      this.headVarianceObservations > 0
        ? roundMetric(
            this.headVarianceSum / this.headVarianceObservations,
            5,
          )
        : roundMetric(this.latestHeadVariance, 5);
    const headMovementRating = classifyHeadMovement(headMovementVariance);

    const footworkTrackedPercent = this.computeFootworkTrackedPercent();
    const isFootworkTracked = this.isFootworkTracked(footworkTrackedPercent);
    const stanceBalancePercent = isFootworkTracked
      ? this.computeStanceBalancePercent(footworkTrackedPercent)
      : 100;
    const footworkRating = isFootworkTracked
      ? this.computeFootworkRating(footworkTrackedPercent, stanceBalancePercent)
      : 'untracked';
    const detectedStance = isFootworkTracked
      ? this.computeDetectedStance(footworkTrackedPercent)
      : 'unknown';
    const crossedFeetCount = isFootworkTracked ? this.crossedFeetCount : 0;
    const flatFootedCount = isFootworkTracked ? this.flatFootedCount : 0;

    const keyMoments = this.buildKeyMoments({
      rawElapsedMs,
      hasMeasurableElapsed,
      totalPunches,
      bursts,
      guardDropsWhilePunching,
      lateRoundGuardDrops,
      lateRoundThresholdMs,
      openingPacePpm,
      midPacePpm,
      finishPacePpm,
      evaluatedExchanges,
      postComboHeadMovementPercent,
      headMovementRating,
      footworkRating,
    });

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
      headMovementRating,
      cuesDelivered: this.cuesDelivered.map((cue) => ({ ...cue })),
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
      keyMoments,
      footworkRating,
      footworkTrackedPercent,
      stanceBalancePercent,
      crossedFeetCount,
      flatFootedCount,
      detectedStance,
    };
  }

  private buildKeyMoments(input: {
    rawElapsedMs: number;
    hasMeasurableElapsed: boolean;
    totalPunches: number;
    bursts: Array<{
      startActiveMs: number;
      left: number;
      right: number;
      count: number;
    }>;
    guardDropsWhilePunching: number;
    lateRoundGuardDrops: number;
    lateRoundThresholdMs: number;
    openingPacePpm: number;
    midPacePpm: number;
    finishPacePpm: number;
    evaluatedExchanges: CompletedExchange[];
    postComboHeadMovementPercent: number;
    headMovementRating: HeadMovementRating;
    footworkRating: FootworkRating;
  }): RoundKeyMoment[] {
    const primary: RoundKeyMoment[] = [];
    const secondary: RoundKeyMoment[] = [];

    // 1. Flurries (>= 3 punches)
    const flurries = input.bursts
      .filter((b) => b.count >= 3)
      .sort(
        (a, b) => b.count - a.count || a.startActiveMs - b.startActiveMs,
      );
    for (let i = 0; i < Math.min(2, flurries.length); i += 1) {
      const f = flurries[i];
      const moment: RoundKeyMoment = {
        timestampSec: roundMetric(f.startActiveMs / 1000, 1),
        type: 'flurry',
        detail: `${f.count}-punch flurry (${f.left}L/${f.right}R)`,
      };
      if (i === 0) {
        primary.push(moment);
      } else {
        secondary.push(moment);
      }
    }

    // 2. Lulls
    const sortedLulls = [...this.lullRecords].sort(
      (a, b) => b.durationMs - a.durationMs || a.startActiveMs - b.startActiveMs,
    );
    for (let i = 0; i < Math.min(2, sortedLulls.length); i += 1) {
      const l = sortedLulls[i];
      const moment: RoundKeyMoment = {
        timestampSec: roundMetric(l.startActiveMs / 1000, 1),
        type: 'lull',
        detail: `${roundMetric(l.durationMs / 1000, 1)}s inactivity lull with no punches thrown`,
      };
      if (i === 0) {
        primary.push(moment);
      } else {
        secondary.push(moment);
      }
    }

    // 3. Guard habits (deduplicate by timestampSec so a single late-round punching drop is never reported twice)
    let primaryGuardTimestampSec: number | null = null;
    if (input.guardDropsWhilePunching > 0) {
      const firstPunchDrop = this.guardDropRecords.find((d) => d.whilePunching);
      if (firstPunchDrop) {
        const droppedHand = firstPunchDrop.side === 'left' ? 'Left' : 'Right';
        const throwingHand = firstPunchDrop.side === 'left' ? 'right' : 'left';
        primaryGuardTimestampSec = roundMetric(
          firstPunchDrop.activeOffsetMs / 1000,
          1,
        );
        primary.push({
          timestampSec: primaryGuardTimestampSec,
          type: 'guard_habit',
          detail: `${droppedHand} hand dropped while throwing ${throwingHand} (${input.guardDropsWhilePunching}x)`,
        });
      }
    } else if (this.guardDropRecords.length > 0) {
      const longestDrop = [...this.guardDropRecords].sort(
        (a, b) =>
          b.durationMs - a.durationMs || a.activeOffsetMs - b.activeOffsetMs,
      )[0];
      const handLabel = longestDrop.side === 'left' ? 'Left' : 'Right';
      primaryGuardTimestampSec = roundMetric(
        longestDrop.activeOffsetMs / 1000,
        1,
      );
      primary.push({
        timestampSec: primaryGuardTimestampSec,
        type: 'guard_habit',
        detail: `${handLabel} guard drifted low for ${roundMetric(longestDrop.durationMs / 1000, 1)}s`,
      });
    }

    if (input.hasMeasurableElapsed && input.lateRoundGuardDrops > 0) {
      const firstDistinctLate = this.guardDropRecords.find(
        (d) =>
          d.activeOffsetMs >= input.lateRoundThresholdMs &&
          roundMetric(d.activeOffsetMs / 1000, 1) !== primaryGuardTimestampSec,
      );
      if (firstDistinctLate) {
        secondary.push({
          timestampSec: roundMetric(firstDistinctLate.activeOffsetMs / 1000, 1),
          type: 'guard_habit',
          detail: `Late-round ${firstDistinctLate.side} guard fade (${input.lateRoundGuardDrops} ${input.lateRoundGuardDrops === 1 ? 'drop' : 'drops'} in final 30%)`,
        });
      }
    }

    // 4. Strong finish
    if (
      input.hasMeasurableElapsed &&
      input.rawElapsedMs >= 9000 &&
      input.totalPunches >= 4 &&
      input.finishPacePpm >= 20 &&
      (input.finishPacePpm >= input.openingPacePpm * 1.15 ||
        input.finishPacePpm >= input.midPacePpm * 1.25)
    ) {
      primary.push({
        timestampSec: roundMetric((input.rawElapsedMs * 2) / 3 / 1000, 1),
        type: 'strong_finish',
        detail: `Strong final third at ${input.finishPacePpm} PPM (vs ${input.openingPacePpm} PPM opening)`,
      });
    }

    // 5. Static head
    const staticExchanges = input.evaluatedExchanges.filter((ex) => !ex.moved);
    if (
      input.evaluatedExchanges.length >= 2 &&
      input.postComboHeadMovementPercent < 40 &&
      staticExchanges.length > 0
    ) {
      primary.push({
        timestampSec: roundMetric(staticExchanges[0].endActiveMs / 1000, 1),
        type: 'static_head',
        detail: `Head stayed on center line after ${staticExchanges.length} of ${input.evaluatedExchanges.length} exchanges`,
      });
    } else if (
      input.headMovementRating === 'low' &&
      this.firstStaticHeadOffsetMs !== null &&
      input.hasMeasurableElapsed &&
      input.rawElapsedMs >= 3000
    ) {
      primary.push({
        timestampSec: roundMetric(this.firstStaticHeadOffsetMs / 1000, 1),
        type: 'static_head',
        detail: 'Head stayed static on the center line',
      });
    }

    // 6. Footwork habits (only when footwork was actually tracked)
    if (input.footworkRating !== 'untracked') {
      let addedPrimaryFootwork = false;
      if (this.crossedEpisodes.length > 0) {
        const longestCross = [...this.crossedEpisodes].sort(
          (a, b) =>
            b.durationMs - a.durationMs || a.activeOffsetMs - b.activeOffsetMs,
        )[0];
        primary.push({
          timestampSec: roundMetric(longestCross.activeOffsetMs / 1000, 1),
          type: 'footwork',
          detail: `${longestCross.isCrossover ? 'Feet crossed' : 'Stance base narrowed'} (${this.crossedFeetCount}x, ${roundMetric(longestCross.durationMs / 1000, 1)}s)`,
        });
        addedPrimaryFootwork = true;
      }
      if (this.flatFootedRecords.length > 0) {
        const firstFlat = this.flatFootedRecords[0];
        const flatMoment: RoundKeyMoment = {
          timestampSec: roundMetric(firstFlat.activeOffsetMs / 1000, 1),
          type: 'footwork',
          detail: `Flat-footed stretch with minimal ankle mobility (${this.flatFootedCount}x)`,
        };
        if (!addedPrimaryFootwork) {
          primary.push(flatMoment);
        } else {
          secondary.push(flatMoment);
        }
      }
    }

    const selected = [...primary, ...secondary].slice(0, MAX_KEY_MOMENTS);
    selected.sort((a, b) => a.timestampSec - b.timestampSec);
    return selected;
  }
}
