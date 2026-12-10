import { describe, expect, it } from 'vitest';
import {
  CUE_PRIORITY_RANK,
  MAX_ROUND_DURATION_SECONDS,
  MIN_ROUND_DURATION_SECONDS,
  POSE_LANDMARK,
  ROUND_DURATIONS_SECONDS,
  ROUND_DURATION_PRESETS_SECONDS,
  VOICE_PERSONA_IDS,
  normalizeRoundDurationSeconds,
} from '../types';

describe('core domain constants', () => {
  it('maps MediaPipe BlazePose landmark indices accurately', () => {
    expect(POSE_LANDMARK).toEqual({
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
    });
  });

  it('orders cue priorities monotonically from low to critical', () => {
    expect(CUE_PRIORITY_RANK.low).toBeLessThan(CUE_PRIORITY_RANK.medium);
    expect(CUE_PRIORITY_RANK.medium).toBeLessThan(CUE_PRIORITY_RANK.high);
    expect(CUE_PRIORITY_RANK.high).toBeLessThan(CUE_PRIORITY_RANK.critical);
  });

  it('exposes canonical frozen round durations, voice persona IDs, landmarks, and ranks', () => {
    expect(MIN_ROUND_DURATION_SECONDS).toBe(10);
    expect(MAX_ROUND_DURATION_SECONDS).toBe(600);
    expect(ROUND_DURATION_PRESETS_SECONDS).toEqual([60, 120, 180]);
    expect(ROUND_DURATIONS_SECONDS).toEqual([60, 120, 180]);
    expect(ROUND_DURATIONS_SECONDS).toBe(ROUND_DURATION_PRESETS_SECONDS);
    expect(VOICE_PERSONA_IDS).toEqual([
      'default_male',
      'default_female',
      'old_school_cornerman',
      'calm_technician',
      'drill_sergeant',
      'zen_counterpuncher',
      'custom',
    ]);
    expect(Object.isFrozen(POSE_LANDMARK)).toBe(true);
    expect(Object.isFrozen(ROUND_DURATION_PRESETS_SECONDS)).toBe(true);
    expect(Object.isFrozen(ROUND_DURATIONS_SECONDS)).toBe(true);
    expect(Object.isFrozen(VOICE_PERSONA_IDS)).toBe(true);
    expect(Object.isFrozen(CUE_PRIORITY_RANK)).toBe(true);
  });

  it('normalizes round durations into integer [10, 600] and rejects non-finite or non-numeric inputs to fallback', () => {
    expect(normalizeRoundDurationSeconds(10)).toBe(10);
    expect(normalizeRoundDurationSeconds(45)).toBe(45);
    expect(normalizeRoundDurationSeconds(600)).toBe(600);
    expect(normalizeRoundDurationSeconds(44.6)).toBe(45);
    expect(normalizeRoundDurationSeconds(44.4)).toBe(44);
    expect(normalizeRoundDurationSeconds(0)).toBe(10);
    expect(normalizeRoundDurationSeconds(-30)).toBe(10);
    expect(normalizeRoundDurationSeconds(999)).toBe(600);
    expect(normalizeRoundDurationSeconds(NaN)).toBe(180);
    expect(normalizeRoundDurationSeconds(Infinity)).toBe(180);
    expect(normalizeRoundDurationSeconds(-Infinity, 120)).toBe(120);
    expect(normalizeRoundDurationSeconds('45', 90)).toBe(90);
  });
});
