/**
 * Pure, DOM-free core types and constants for Boxing Mate.
 */

/**
 * Canonical MediaPipe BlazePose 33-landmark indices used by Boxing Mate heuristics.
 */
export const POSE_LANDMARK = Object.freeze({
  NOSE: 0,
  LEFT_EYE: 2,
  RIGHT_EYE: 5,
  LEFT_EAR: 7,
  RIGHT_EAR: 8,
  LEFT_SHOULDER: 11,
  RIGHT_SHOULDER: 12,
  LEFT_ELBOW: 13,
  RIGHT_ELBOW: 14,
  LEFT_WRIST: 15,
  RIGHT_WRIST: 16,
  LEFT_HIP: 23,
  RIGHT_HIP: 24,
  LEFT_KNEE: 25,
  RIGHT_KNEE: 26,
  LEFT_ANKLE: 27,
  RIGHT_ANKLE: 28,
  LEFT_HEEL: 29,
  RIGHT_HEEL: 30,
  LEFT_FOOT_INDEX: 31,
  RIGHT_FOOT_INDEX: 32,
} as const);

export type PoseLandmarkIndex =
  (typeof POSE_LANDMARK)[keyof typeof POSE_LANDMARK];

/**
 * Single normalized 3D pose landmark emitted by pose tracking or replay/demo sources.
 */
export interface PoseLandmark {
  x: number;
  y: number;
  z: number;
  visibility?: number;
}

/**
 * Timestamped frame of pose landmarks.
 */
export interface PoseFrame {
  timestampMs: number;
  landmarks: PoseLandmark[];
}

/**
 * Minimum and maximum supported boxing round durations in seconds (10s to 10m).
 */
export const MIN_ROUND_DURATION_SECONDS = 10;
export const MAX_ROUND_DURATION_SECONDS = 600;

/**
 * Supported boxing round duration in seconds (integer in 10..600).
 */
export type RoundDurationSeconds = number;

export const ROUND_DURATION_PRESETS_SECONDS: readonly RoundDurationSeconds[] =
  Object.freeze([60, 120, 180] as const);

/**
 * Backwards-compatible alias for standard 1, 2, and 3 minute presets.
 */
export const ROUND_DURATIONS_SECONDS: readonly RoundDurationSeconds[] =
  ROUND_DURATION_PRESETS_SECONDS;

/**
 * Normalizes an arbitrary duration candidate into a valid integer in [10, 600],
 * rejecting NaN, Infinity, and non-numeric inputs back to `fallback`.
 */
export function normalizeRoundDurationSeconds(
  candidate: unknown,
  fallback: RoundDurationSeconds = 180,
): RoundDurationSeconds {
  if (typeof candidate !== 'number' || !Number.isFinite(candidate)) {
    return fallback;
  }
  const rounded = Math.round(candidate);
  return Math.min(
    MAX_ROUND_DURATION_SECONDS,
    Math.max(MIN_ROUND_DURATION_SECONDS, rounded),
  );
}

/**
 * Deterministic round timer state machine phases.
 */
export type RoundPhase = 'idle' | 'countdown' | 'active' | 'paused' | 'ended';

/**
 * Available cornerman voice personas.
 */
export type VoicePersonaId =
  | 'default_male'
  | 'default_female'
  | 'old_school_cornerman'
  | 'calm_technician'
  | 'drill_sergeant'
  | 'zen_counterpuncher'
  | 'custom';

export const VOICE_PERSONA_IDS: readonly VoicePersonaId[] = Object.freeze([
  'default_male',
  'default_female',
  'old_school_cornerman',
  'calm_technician',
  'drill_sergeant',
  'zen_counterpuncher',
  'custom',
] as const);

/**
 * Voice synthesis routing backend preference.
 */
export type VoiceBackend = 'auto' | 'browser' | 'custom';

export const VOICE_BACKENDS: readonly VoiceBackend[] = Object.freeze([
  'auto',
  'browser',
  'custom',
] as const);

/**
 * Strict identifier format for server-stored voice-cloning profiles.
 */
export const VOICE_PROFILE_ID_REGEX = /^vp_[a-f0-9]{16}$/;

export function isValidVoiceProfileId(value: unknown): value is string {
  return typeof value === 'string' && VOICE_PROFILE_ID_REGEX.test(value);
}

/**
 * Public metadata summary for a saved voice-cloning profile.
 */
export interface VoiceProfileSummary {
  id: string;
  name: string;
  createdAt: string;
  sampleMimeType: string;
  sampleSizeBytes: number;
  sampleDurationSeconds?: number;
  prewarmedCount: number;
}

/**
 * Coaching cue categories emitted by the live heuristics loop.
 */
export type CueCategory =
  | 'pacing'
  | 'guard'
  | 'footwork'
  | 'lull'
  | 'head_movement'
  | 'positive';

/**
 * Relative urgency level for coaching cue arbitration.
 */
export type CuePriority = 'low' | 'medium' | 'high' | 'critical';

export const CUE_PRIORITY_RANK: Readonly<Record<CuePriority, number>> =
  Object.freeze({
    low: 1,
    medium: 2,
    high: 3,
    critical: 4,
  });

/**
 * Live coaching cue scheduled for voice playback.
 */
export interface CoachingCue {
  id: string;
  category: CueCategory;
  priority: CuePriority;
  text: string;
  timestampMs: number;
  /** Optional identifier for per-issue cooldown deduplication (e.g. 'left_guard_drop'). */
  issueKey?: string;
  /** Optional override allowing urgent cues (e.g. 30s/10s pacing warnings) to bypass global cooldown. */
  bypassGlobalCooldown?: boolean;
}

export type PunchSide = 'left' | 'right';

export interface PunchEvent {
  timestampMs: number;
  side: PunchSide;
  peakVelocity?: number;
}

export interface GuardDropEvent {
  timestampMs: number;
  side: PunchSide;
  durationMs: number;
  severity?: number;
}

export type HeadMovementRating = 'low' | 'moderate' | 'high';

export type FootworkRating = 'untracked' | 'flat' | 'active' | 'sharp';

export type BoxingStance = 'orthodox' | 'southpaw' | 'switch' | 'unknown';

export type FootworkLiveState = 'untracked' | 'balanced' | 'crossed' | 'flat';

export interface AnalyzerFrameResult {
  cues: CoachingCue[];
  footworkState: FootworkLiveState;
  detectedStance: BoxingStance;
}

export type DominantGuardDropSide = 'left' | 'right' | 'both' | 'none';

export type RoundKeyMomentType =
  | 'flurry'
  | 'lull'
  | 'guard_habit'
  | 'strong_finish'
  | 'static_head'
  | 'footwork';

export interface RoundKeyMoment {
  timestampSec: number;
  type: RoundKeyMomentType;
  detail: string;
}

/**
 * Aggregated round telemetry captured during Loop 1 (real-time frame processing)
 * and consumed by Loop 2 (end-of-round cornerman summary).
 */
export interface RoundTelemetry {
  roundDurationSeconds: RoundDurationSeconds;
  elapsedSeconds: number;
  totalPunches: number;
  leftPunches: number;
  rightPunches: number;
  punchEvents: PunchEvent[];
  punchesPerMinute: number;
  earlyHalfPpm: number;
  lateHalfPpm: number;
  paceDropOffPercent: number;
  guardDisciplinePercent: number;
  guardDropCount: number;
  leftGuardDropCount: number;
  rightGuardDropCount: number;
  guardDropEvents: GuardDropEvent[];
  lullCount: number;
  longestLullSeconds: number;
  headMovementVariance: number;
  headMovementRating: HeadMovementRating;
  cuesDelivered: CoachingCue[];
  comboCount?: number;
  longestCombo?: number;
  singleShotRatio?: number;
  avgComboLength?: number;
  guardDropsWhilePunching?: number;
  guardDropsIdle?: number;
  dominantGuardDropSide?: DominantGuardDropSide;
  lateRoundGuardDrops?: number;
  openingPacePpm?: number;
  midPacePpm?: number;
  finishPacePpm?: number;
  postComboHeadMovementPercent?: number;
  keyMoments?: RoundKeyMoment[];
  footworkRating?: FootworkRating;
  footworkTrackedPercent?: number;
  stanceBalancePercent?: number;
  crossedFeetCount?: number;
  flatFootedCount?: number;
  detectedStance?: BoxingStance;
}

export interface RoundScorecard {
  roundDurationSeconds: RoundDurationSeconds;
  elapsedSeconds: number;
  totalPunches: number;
  leftPunches: number;
  rightPunches: number;
  punchesPerMinute: number;
  guardDisciplinePercent: number;
  paceDropOffPercent: number;
  guardDrops: number;
  lulls: number;
  headMovement: HeadMovementRating;
  footworkRating: FootworkRating;
  stanceBalancePercent: number;
  detectedStance: BoxingStance;
  grade?: string;
}

/**
 * End-of-round spoken and visual cornerman breakdown generated in Loop 2.
 */
export interface CornermanSummary {
  headline: string;
  spokenText: string;
  strengths: string[];
  improvements: string[];
  scorecard: RoundScorecard;
  persona: VoicePersonaId;
  source: 'deterministic' | 'llm' | 'custom';
}

export interface SummaryRequest {
  telemetry: RoundTelemetry;
  persona: VoicePersonaId;
  customEndpoint?: string;
}

/**
 * Pluggable end-of-round summary generator (deterministic by default, LLM-ready).
 */
export interface SummaryAdapter {
  readonly id: string;
  generateSummary(request: SummaryRequest): Promise<CornermanSummary>;
}

export interface VoiceSpeakOptions {
  persona?: VoicePersonaId;
  rate?: number;
  pitch?: number;
  volume?: number;
  interrupt?: boolean;
  customEndpoint?: string;
  voiceProfileId?: string | null;
}

/**
 * Pluggable speech synthesis / TTS output adapter.
 */
export interface VoiceAdapter {
  readonly id: string;
  isSupported(): boolean;
  unlock(): Promise<void> | void;
  speak(text: string, options?: VoiceSpeakOptions): Promise<void>;
  stop(): void;
}

/**
 * Minimal DOM-free HTTP types for injectable fetch adapters.
 */
export interface HttpResponseLike {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  arrayBuffer?(): Promise<ArrayBuffer>;
}

export interface HttpRequestInitLike {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

export type FetchLike = (
  input: string,
  init?: HttpRequestInitLike,
) => Promise<HttpResponseLike>;
