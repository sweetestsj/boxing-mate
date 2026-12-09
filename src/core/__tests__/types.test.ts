import { describe, expect, it } from 'vitest';
import {
  CUE_PRIORITY_RANK,
  POSE_LANDMARK,
  ROUND_DURATIONS_SECONDS,
  VOICE_PERSONA_IDS,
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
    });
  });

  it('orders cue priorities monotonically from low to critical', () => {
    expect(CUE_PRIORITY_RANK.low).toBeLessThan(CUE_PRIORITY_RANK.medium);
    expect(CUE_PRIORITY_RANK.medium).toBeLessThan(CUE_PRIORITY_RANK.high);
    expect(CUE_PRIORITY_RANK.high).toBeLessThan(CUE_PRIORITY_RANK.critical);
  });

  it('exposes canonical frozen round durations, voice persona IDs, landmarks, and ranks', () => {
    expect(ROUND_DURATIONS_SECONDS).toEqual([60, 120, 180]);
    expect(VOICE_PERSONA_IDS).toEqual([
      'default_male',
      'default_female',
      'old_school_cornerman',
      'calm_technician',
      'custom',
    ]);
    expect(Object.isFrozen(POSE_LANDMARK)).toBe(true);
    expect(Object.isFrozen(ROUND_DURATIONS_SECONDS)).toBe(true);
    expect(Object.isFrozen(VOICE_PERSONA_IDS)).toBe(true);
    expect(Object.isFrozen(CUE_PRIORITY_RANK)).toBe(true);
  });
});
