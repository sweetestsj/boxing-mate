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
 * Supported boxing round durations in seconds (1, 2, or 3 minutes).
 */
export type RoundDurationSeconds = 60 | 120 | 180;

export const ROUND_DURATIONS_SECONDS: readonly RoundDurationSeconds[] =
  Object.freeze([60, 120, 180] as const);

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
  | 'custom';

export const VOICE_PERSONA_IDS: readonly VoicePersonaId[] = Object.freeze([
  'default_male',
  'default_female',
  'old_school_cornerman',
  'calm_technician',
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
 * Coaching cue categories emitted by the live heuristics loop.
 */
export type CueCategory =
  | 'pacing'
  | 'guard'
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
