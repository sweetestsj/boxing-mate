import { describe, expect, it } from 'vitest';
import { BoxingAnalyzer } from '../analyzer';
import { POSE_LANDMARK, type PoseFrame, type PoseLandmark } from '../types';

function createBaseLandmarks(scale = 1, offsetX = 0.5, offsetY = 0.4): PoseLandmark[] {
  const landmarks: PoseLandmark[] = Array.from({ length: 33 }, () => ({
    x: offsetX,
    y: offsetY,
    z: 0,
    visibility: 1,
  }));

  const s = scale;
  landmarks[POSE_LANDMARK.NOSE] = { x: offsetX, y: offsetY - 0.12 * s, z: -0.05 * s, visibility: 1 };
  landmarks[POSE_LANDMARK.LEFT_EYE] = { x: offsetX + 0.02 * s, y: offsetY - 0.14 * s, z: -0.05 * s, visibility: 1 };
  landmarks[POSE_LANDMARK.RIGHT_EYE] = { x: offsetX - 0.02 * s, y: offsetY - 0.14 * s, z: -0.05 * s, visibility: 1 };
  landmarks[POSE_LANDMARK.LEFT_EAR] = { x: offsetX + 0.05 * s, y: offsetY - 0.12 * s, z: 0, visibility: 1 };
  landmarks[POSE_LANDMARK.RIGHT_EAR] = { x: offsetX - 0.05 * s, y: offsetY - 0.12 * s, z: 0, visibility: 1 };

  landmarks[POSE_LANDMARK.LEFT_SHOULDER] = { x: offsetX + 0.125 * s, y: offsetY, z: 0, visibility: 1 };
  landmarks[POSE_LANDMARK.RIGHT_SHOULDER] = { x: offsetX - 0.125 * s, y: offsetY, z: 0, visibility: 1 };

  // Orthodox high guard: wrists near chin, elbows tucked
  landmarks[POSE_LANDMARK.LEFT_ELBOW] = { x: offsetX + 0.14 * s, y: offsetY + 0.11 * s, z: -0.04 * s, visibility: 1 };
  landmarks[POSE_LANDMARK.RIGHT_ELBOW] = { x: offsetX - 0.14 * s, y: offsetY + 0.11 * s, z: -0.04 * s, visibility: 1 };
  landmarks[POSE_LANDMARK.LEFT_WRIST] = { x: offsetX + 0.06 * s, y: offsetY - 0.08 * s, z: -0.09 * s, visibility: 1 };
  landmarks[POSE_LANDMARK.RIGHT_WRIST] = { x: offsetX - 0.06 * s, y: offsetY - 0.08 * s, z: -0.09 * s, visibility: 1 };

  landmarks[POSE_LANDMARK.LEFT_HIP] = { x: offsetX + 0.09 * s, y: offsetY + 0.28 * s, z: 0, visibility: 1 };
  landmarks[POSE_LANDMARK.RIGHT_HIP] = { x: offsetX - 0.09 * s, y: offsetY + 0.28 * s, z: 0, visibility: 1 };

  return landmarks;
}

function makeGuardFrame(
  timestampMs: number,
  overrides: Partial<Record<number, PoseLandmark>> = {},
  scale = 1,
): PoseFrame {
  const landmarks = createBaseLandmarks(scale);
  for (const [idxStr, lm] of Object.entries(overrides)) {
    if (lm) {
      landmarks[Number(idxStr)] = lm;
    }
  }
  return { timestampMs, landmarks };
}

function extendLeftJab(timestampMs: number, forwardOnly = false): PoseFrame {
  if (forwardOnly) {
    return makeGuardFrame(timestampMs, {
      [POSE_LANDMARK.LEFT_ELBOW]: { x: 0.59, y: 0.36, z: -0.20, visibility: 1 },
      [POSE_LANDMARK.LEFT_WRIST]: { x: 0.55, y: 0.32, z: -0.40, visibility: 1 },
    });
  }
  return makeGuardFrame(timestampMs, {
    [POSE_LANDMARK.LEFT_ELBOW]: { x: 0.78, y: 0.36, z: -0.08, visibility: 1 },
    [POSE_LANDMARK.LEFT_WRIST]: { x: 0.94, y: 0.32, z: -0.15, visibility: 1 },
  });
}

function extendRightCross(timestampMs: number): PoseFrame {
  return makeGuardFrame(timestampMs, {
    [POSE_LANDMARK.RIGHT_ELBOW]: { x: 0.22, y: 0.36, z: -0.08, visibility: 1 },
    [POSE_LANDMARK.RIGHT_WRIST]: { x: 0.06, y: 0.32, z: -0.15, visibility: 1 },
  });
}

describe('BoxingAnalyzer', () => {
  it('gracefully ignores invalid, low-visibility, NaN, degenerate, and out-of-order frames', () => {
    const analyzer = new BoxingAnalyzer({ roundDurationSeconds: 60 });

    // Nullish/malformed frames
    expect(analyzer.processFrame(null as unknown as PoseFrame)).toEqual([]);
    expect(analyzer.processFrame({ timestampMs: NaN, landmarks: [] })).toEqual([]);
    expect(analyzer.processFrame({ timestampMs: -10, landmarks: createBaseLandmarks() })).toEqual([]);
    expect(analyzer.processFrame({ timestampMs: 0, landmarks: [] })).toEqual([]);

    // NaN coordinate
    const nanFrame = makeGuardFrame(100, {
      [POSE_LANDMARK.LEFT_WRIST]: { x: NaN, y: 0.3, z: 0, visibility: 1 },
    });
    expect(analyzer.processFrame(nanFrame)).toEqual([]);

    // Low visibility
    const lowVis = makeGuardFrame(200, {
      [POSE_LANDMARK.NOSE]: { x: 0.5, y: 0.28, z: 0, visibility: 0.2 },
    });
    expect(analyzer.processFrame(lowVis)).toEqual([]);

    // Zero shoulder width (degenerate pose)
    const collapsed = makeGuardFrame(300, {
      [POSE_LANDMARK.LEFT_SHOULDER]: { x: 0.5, y: 0.4, z: 0, visibility: 1 },
      [POSE_LANDMARK.RIGHT_SHOULDER]: { x: 0.5, y: 0.4, z: 0, visibility: 1 },
    });
    expect(analyzer.processFrame(collapsed)).toEqual([]);

    // Valid frame at t=1000
    expect(analyzer.processFrame(makeGuardFrame(1000))).toEqual([]);

    // Out-of-order / duplicate timestamps after t=1000 are ignored
    expect(analyzer.processFrame(extendLeftJab(1000))).toEqual([]);
    expect(analyzer.processFrame(extendLeftJab(900))).toEqual([]);

    const telemetry = analyzer.getTelemetry(1000);
    expect(telemetry.totalPunches).toBe(0);
    expect(telemetry.guardDropCount).toBe(0);
  });

  it('detects left and right punches (both lateral and forward z) and prevents double-counting while held extended', () => {
    const analyzer = new BoxingAnalyzer({ roundDurationSeconds: 60 });

    analyzer.processFrame(makeGuardFrame(0));
    // Throw lateral left jab
    analyzer.processFrame(extendLeftJab(100));
    // Hold arm extended across multiple frames — must NOT double-count
    analyzer.processFrame(extendLeftJab(200));
    analyzer.processFrame(extendLeftJab(400));
    analyzer.processFrame(extendLeftJab(600));
    // Retract
    analyzer.processFrame(makeGuardFrame(800));

    // Throw forward left jab toward camera
    analyzer.processFrame(extendLeftJab(900, true));
    analyzer.processFrame(makeGuardFrame(1100));

    // Throw right cross
    analyzer.processFrame(extendRightCross(1200));
    analyzer.processFrame(makeGuardFrame(1400));

    const telemetry = analyzer.getTelemetry(60_000);
    expect(telemetry.leftPunches).toBe(2);
    expect(telemetry.rightPunches).toBe(1);
    expect(telemetry.totalPunches).toBe(3);
    expect(telemetry.punchesPerMinute).toBe(3);
    expect(telemetry.punchEvents).toHaveLength(3);
    expect(telemetry.punchEvents[0]).toMatchObject({ side: 'left', timestampMs: 100 });
    expect(telemetry.punchEvents[1]).toMatchObject({ side: 'left', timestampMs: 900 });
    expect(telemetry.punchEvents[2]).toMatchObject({ side: 'right', timestampMs: 1200 });
  });

  it('ignores slow non-punch arm extensions', () => {
    const analyzer = new BoxingAnalyzer();
    analyzer.processFrame(makeGuardFrame(0));
    // Very slow extension over 3 seconds (speed < threshold)
    analyzer.processFrame(extendLeftJab(3000));

    expect(analyzer.getTelemetry(3000).totalPunches).toBe(0);
  });

  it('computes early vs late half PPM and pace drop-off % accurately', () => {
    const analyzer = new BoxingAnalyzer({ roundDurationSeconds: 60 });
    const feedGuardRange = (startMs: number, endMs: number, stepMs = 1000) => {
      for (let t = startMs; t <= endMs; t += stepMs) {
        analyzer.processFrame(makeGuardFrame(t));
      }
    };

    feedGuardRange(0, 800);

    // 4 punches in first half (0..30s)
    for (let i = 0; i < 4; i += 1) {
      const base = 1000 + i * 2000;
      analyzer.processFrame(makeGuardFrame(base - 100));
      analyzer.processFrame(extendLeftJab(base));
      analyzer.processFrame(makeGuardFrame(base + 200));
      analyzer.processFrame(makeGuardFrame(base + 1100));
    }

    feedGuardRange(8000, 39_000);

    // 1 punch in second half (30..60s)
    analyzer.processFrame(makeGuardFrame(39_900));
    analyzer.processFrame(extendRightCross(40_000));
    analyzer.processFrame(makeGuardFrame(40_200));
    feedGuardRange(41_000, 60_000);

    const telemetry = analyzer.getTelemetry(60_000);
    expect(telemetry.earlyHalfPpm).toBe(8); // 4 punches in 0.5 min
    expect(telemetry.lateHalfPpm).toBe(2); // 1 punch in 0.5 min
    expect(telemetry.paceDropOffPercent).toBe(75);
  });

  it('prevents phantom guard drops, false lulls, and skewed pace across pauses and large frame gaps', () => {
    // Repro 1: brief 50ms low wrist dip before a 20s pause must NOT trigger phantom guard drop or lull
    const analyzer = new BoxingAnalyzer({
      roundDurationSeconds: 60,
      guardDropDebounceMs: 450,
      lullThresholdMs: 5000,
    });
    for (let t = 0; t <= 4900; t += 500) {
      analyzer.processFrame(makeGuardFrame(t));
    }
    analyzer.processFrame(
      makeGuardFrame(4950, {
        [POSE_LANDMARK.LEFT_WRIST]: { x: 0.62, y: 0.58, z: 0, visibility: 1 },
      }),
    );

    // 20s pause/gap -> resume with hands high
    const resumeCues = analyzer.processFrame(makeGuardFrame(25_000));
    expect(resumeCues).toEqual([]);
    const tAfterGap = analyzer.getTelemetry();
    expect(tAfterGap.guardDropCount).toBe(0);
    expect(tAfterGap.guardDisciplinePercent).toBe(100);
    expect(tAfterGap.lullCount).toBe(0);
    expect(tAfterGap.elapsedSeconds).toBe(4.95);

    // Explicit notifyPause() prevents bridging transient drops even across short 1s gaps
    analyzer.processFrame(
      makeGuardFrame(25_200, {
        [POSE_LANDMARK.LEFT_WRIST]: { x: 0.62, y: 0.58, z: 0, visibility: 1 },
      }),
    );
    analyzer.notifyPause();
    const afterNotifyPause = analyzer.processFrame(
      makeGuardFrame(26_000, {
        [POSE_LANDMARK.LEFT_WRIST]: { x: 0.62, y: 0.58, z: 0, visibility: 1 },
      }),
    );
    expect(afterNotifyPause.some((c) => c.category === 'guard')).toBe(false);

    // Repro 2: 60s active round with 40s wall-clock pause splits early/late pace by active time
    const paceAnalyzer = new BoxingAnalyzer({ roundDurationSeconds: 60 });
    paceAnalyzer.processFrame(makeGuardFrame(0));
    paceAnalyzer.processFrame(makeGuardFrame(900));
    paceAnalyzer.processFrame(extendLeftJab(1000));
    paceAnalyzer.processFrame(makeGuardFrame(1200));
    for (let t = 2000; t <= 5000; t += 1000) {
      paceAnalyzer.processFrame(makeGuardFrame(t));
    }

    // 40s pause (t=5000 -> t=45_000); active elapsed stays 5000ms
    paceAnalyzer.processFrame(makeGuardFrame(45_000));
    // Throw 8 punches over active seconds 5..25s (t=45_000..65_000)
    for (let i = 0; i < 8; i += 1) {
      const punchAt = 46_000 + i * 2000;
      paceAnalyzer.processFrame(makeGuardFrame(punchAt - 100));
      paceAnalyzer.processFrame(extendLeftJab(punchAt));
      paceAnalyzer.processFrame(makeGuardFrame(punchAt + 200));
      paceAnalyzer.processFrame(makeGuardFrame(punchAt + 1100));
    }
    for (let t = 62_000; t <= 65_000; t += 1000) {
      paceAnalyzer.processFrame(makeGuardFrame(t));
    }
    // Throw 2 punches in active seconds 25..60s (t=65_000..100_000)
    for (let t = 66_000; t <= 79_000; t += 1000) {
      paceAnalyzer.processFrame(makeGuardFrame(t));
    }
    paceAnalyzer.processFrame(makeGuardFrame(79_900));
    paceAnalyzer.processFrame(extendRightCross(80_000));
    paceAnalyzer.processFrame(makeGuardFrame(80_200));
    for (let t = 81_000; t <= 89_000; t += 1000) {
      paceAnalyzer.processFrame(makeGuardFrame(t));
    }
    paceAnalyzer.processFrame(makeGuardFrame(89_900));
    paceAnalyzer.processFrame(extendRightCross(90_000));
    paceAnalyzer.processFrame(makeGuardFrame(90_200));
    for (let t = 91_000; t <= 100_000; t += 1000) {
      paceAnalyzer.processFrame(makeGuardFrame(t));
    }

    const paceTelemetry = paceAnalyzer.getTelemetry(60_000);
    expect(paceTelemetry.earlyHalfPpm).toBe(18); // 9 punches in active 0..30s
    expect(paceTelemetry.lateHalfPpm).toBe(4); // 2 punches in active 30..60s
    expect(paceTelemetry.paceDropOffPercent).toBe(77.8);
  });

  it('guards against subnormal and near-zero elapsedActiveMs without NaN or Infinity', () => {
    const analyzer = new BoxingAnalyzer({ roundDurationSeconds: 60 });
    analyzer.processFrame(makeGuardFrame(0));
    analyzer.processFrame(extendLeftJab(100));

    const telemetry = analyzer.getTelemetry(1e-320);
    expect(telemetry.elapsedSeconds).toBe(0);
    expect(telemetry.punchesPerMinute).toBe(0);
    expect(telemetry.earlyHalfPpm).toBe(0);
    expect(telemetry.lateHalfPpm).toBe(0);
    expect(telemetry.paceDropOffPercent).toBe(0);
    expect(telemetry.openingPacePpm).toBe(0);
    expect(telemetry.midPacePpm).toBe(0);
    expect(telemetry.finishPacePpm).toBe(0);
    expect(telemetry.lateRoundGuardDrops).toBe(0);
    expect(Number.isFinite(telemetry.punchesPerMinute)).toBe(true);
    expect(Number.isFinite(telemetry.earlyHalfPpm)).toBe(true);
    expect(Number.isFinite(telemetry.lateHalfPpm)).toBe(true);
    expect(Number.isFinite(telemetry.openingPacePpm)).toBe(true);
    expect(Number.isFinite(telemetry.midPacePpm)).toBe(true);
    expect(Number.isFinite(telemetry.finishPacePpm)).toBe(true);
  });

  it('debounces sustained non-punching guard drops (~450ms) and ignores transient dips or punching arms', () => {
    const analyzer = new BoxingAnalyzer({ guardDropDebounceMs: 450 });

    analyzer.processFrame(makeGuardFrame(0));

    // Transient left hand dip (300ms < 450ms) -> must NOT count
    const leftDropFrame = (ts: number) =>
      makeGuardFrame(ts, {
        [POSE_LANDMARK.LEFT_WRIST]: { x: 0.62, y: 0.58, z: 0, visibility: 1 },
      });

    expect(analyzer.processFrame(leftDropFrame(500))).toEqual([]);
    expect(analyzer.processFrame(leftDropFrame(800))).toEqual([]);
    // Recovered before 450ms
    expect(analyzer.processFrame(makeGuardFrame(900))).toEqual([]);
    expect(analyzer.getTelemetry(900).guardDropCount).toBe(0);

    // Sustained drop >= 450ms -> triggers event and candidate guard cue
    expect(analyzer.processFrame(leftDropFrame(1000))).toEqual([]);
    expect(analyzer.processFrame(leftDropFrame(1300))).toEqual([]);
    const cues = analyzer.processFrame(leftDropFrame(1500));
    expect(cues.some((c) => c.category === 'guard' && c.issueKey === 'left_guard_drop')).toBe(
      true,
    );

    // Continue dropping until 2000ms -> remains 1 episode, duration updates
    analyzer.processFrame(leftDropFrame(2000));
    analyzer.processFrame(makeGuardFrame(2200));

    const telemetry = analyzer.getTelemetry(2200);
    expect(telemetry.leftGuardDropCount).toBe(1);
    expect(telemetry.rightGuardDropCount).toBe(0);
    expect(telemetry.guardDropCount).toBe(1);
    expect(telemetry.guardDropEvents[0].durationMs).toBe(1000);
    expect(telemetry.guardDisciplinePercent).toBeLessThan(100);
    expect(telemetry.guardDisciplinePercent).toBeGreaterThan(0);

    // Low body/extended punch does NOT trigger guard drop on punching arm
    const lowLeftBodyPunch = makeGuardFrame(3000, {
      [POSE_LANDMARK.LEFT_ELBOW]: { x: 0.72, y: 0.48, z: -0.10, visibility: 1 },
      [POSE_LANDMARK.LEFT_WRIST]: { x: 0.90, y: 0.55, z: -0.22, visibility: 1 },
    });
    const bodyPunchCues = analyzer.processFrame(lowLeftBodyPunch);
    expect(bodyPunchCues.some((c) => c.category === 'guard')).toBe(false);
  });

  it('detects 5+ second inactivity lulls and resets on punch activity', () => {
    const analyzer = new BoxingAnalyzer({ lullThresholdMs: 5000 });
    for (let t = 0; t <= 4000; t += 1000) {
      analyzer.processFrame(makeGuardFrame(t));
    }
    expect(analyzer.processFrame(makeGuardFrame(4900)).some((c) => c.category === 'lull')).toBe(
      false,
    );

    const lullCues = analyzer.processFrame(makeGuardFrame(5200));
    expect(lullCues.some((c) => c.category === 'lull' && c.issueKey === 'inactivity_lull')).toBe(
      true,
    );

    // Staying idle during same lull still counts 1 lull episode
    analyzer.processFrame(makeGuardFrame(6100));
    analyzer.processFrame(makeGuardFrame(7000));
    expect(analyzer.getTelemetry(7000).lullCount).toBe(1);
    expect(analyzer.getTelemetry(7000).longestLullSeconds).toBe(7);

    // Punch breaks lull; a subsequent 5s active idle period triggers a 2nd lull
    analyzer.processFrame(extendLeftJab(7100));
    analyzer.processFrame(makeGuardFrame(7300));
    for (let t = 8300; t <= 12_500; t += 1000) {
      analyzer.processFrame(makeGuardFrame(t));
    }
    expect(analyzer.getTelemetry(12_500).lullCount).toBe(2);
  });

  it('classifies head movement variance normalized by shoulder width and flags static center-line head', () => {
    // 1. Static head on center line -> 'low' + static_head cue
    const staticAnalyzer = new BoxingAnalyzer();
    for (let t = 0; t <= 3000; t += 500) {
      const cues = staticAnalyzer.processFrame(makeGuardFrame(t));
      if (t >= 2000) {
        expect(
          cues.some((c) => c.category === 'head_movement' && c.issueKey === 'static_head'),
        ).toBe(true);
      }
    }
    expect(staticAnalyzer.getTelemetry(3000).headMovementRating).toBe('low');

    // 2. Moderate head sway (+/- 0.08 shoulder widths -> variance ~0.0064) -> 'moderate'
    const moderateAnalyzer = new BoxingAnalyzer();
    for (let i = 0; i <= 12; i += 1) {
      const t = i * 250;
      const sign = i % 2 === 0 ? 1 : -1;
      moderateAnalyzer.processFrame(
        makeGuardFrame(t, {
          [POSE_LANDMARK.NOSE]: {
            x: 0.5 + sign * 0.02,
            y: 0.28,
            z: -0.05,
            visibility: 1,
          },
        }),
      );
    }
    expect(moderateAnalyzer.getTelemetry(3000).headMovementRating).toBe(
      'moderate',
    );

    // 3. Active slipping (+/- 0.16 shoulder widths -> variance ~0.025) -> 'high' regardless of camera scale
    const activeSmall = new BoxingAnalyzer();
    const activeLarge = new BoxingAnalyzer();
    for (let i = 0; i <= 12; i += 1) {
      const t = i * 250;
      const slipSign = i % 2 === 0 ? 1 : -1;
      activeSmall.processFrame(
        makeGuardFrame(
          t,
          {
            [POSE_LANDMARK.NOSE]: {
              x: 0.5 + slipSign * 0.04 * 0.5,
              y: 0.4 - 0.12 * 0.5,
              z: -0.025,
              visibility: 1,
            },
          },
          0.5,
        ),
      );
      activeLarge.processFrame(
        makeGuardFrame(
          t,
          {
            [POSE_LANDMARK.NOSE]: {
              x: 0.5 + slipSign * 0.04 * 2,
              y: 0.4 - 0.12 * 2,
              z: -0.1,
              visibility: 1,
            },
          },
          2,
        ),
      );
    }

    const smallTelemetry = activeSmall.getTelemetry(3000);
    const largeTelemetry = activeLarge.getTelemetry(3000);
    expect(smallTelemetry.headMovementRating).toBe('high');
    expect(largeTelemetry.headMovementRating).toBe('high');
    expect(smallTelemetry.headMovementVariance).toBeCloseTo(
      largeTelemetry.headMovementVariance,
      4,
    );
  });

  it('emits positive cue for sustained high pace and tight guard, records cues, and resets cleanly', () => {
    const analyzer = new BoxingAnalyzer({ roundDurationSeconds: 120 });
    analyzer.processFrame(makeGuardFrame(0));

    // Throw 5 clean punches over 8.5s with tight guard
    let foundPositive = false;
    for (let i = 0; i < 5; i += 1) {
      const t = 1000 + i * 1800;
      analyzer.processFrame(makeGuardFrame(t - 100));
      analyzer.processFrame(extendLeftJab(t));
      const cues = analyzer.processFrame(makeGuardFrame(t + 200));
      if (cues.some((c) => c.category === 'positive')) {
        foundPositive = true;
      }
    }
    const finalCues = analyzer.processFrame(makeGuardFrame(9000));
    if (finalCues.some((c) => c.category === 'positive')) {
      foundPositive = true;
    }
    expect(foundPositive).toBe(true);

    analyzer.recordCueDelivered({
      id: 'cue-1',
      category: 'positive',
      priority: 'low',
      text: 'Nice rhythm!',
      timestampMs: 9000,
    });

    const snapshot = analyzer.getTelemetry(9000);
    expect(snapshot.cuesDelivered).toHaveLength(1);
    // JSON serializable and isolated copy
    const roundTripped = JSON.parse(JSON.stringify(snapshot));
    expect(roundTripped).toEqual(snapshot);
    snapshot.punchEvents.push({ timestampMs: 9999, side: 'right' });
    expect(analyzer.getTelemetry(9000).punchEvents).toHaveLength(5);

    analyzer.reset(180);
    expect(analyzer.getTelemetry()).toMatchObject({
      roundDurationSeconds: 180,
      elapsedSeconds: 0,
      totalPunches: 0,
      guardDropCount: 0,
      guardDisciplinePercent: 100,
      lullCount: 0,
      cuesDelivered: [],
      comboCount: 0,
      longestCombo: 0,
      singleShotRatio: 0,
      avgComboLength: 0,
      guardDropsWhilePunching: 0,
      guardDropsIdle: 0,
      dominantGuardDropSide: 'none',
      lateRoundGuardDrops: 0,
      openingPacePpm: 0,
      midPacePpm: 0,
      finishPacePpm: 0,
      postComboHeadMovementPercent: 0,
      keyMoments: [],
      footworkRating: 'untracked',
      footworkTrackedPercent: 0,
      stanceBalancePercent: 100,
      crossedFeetCount: 0,
      flatFootedCount: 0,
      detectedStance: 'unknown',
    });
    expect(analyzer.getFootworkState()).toBe('untracked');
  });

  it('detects combinations (<=900ms), single-shot streaks, pause boundaries, and single_shots cue', () => {
    // 1. Combo of 3 punches at 1000, 1400, 1900 (gaps 400ms & 500ms <= 900ms),
    //    then gap of 901ms to punch at 2801 + punch at 3201 (combo of 2),
    //    then isolated single shot at 5000.
    const analyzer = new BoxingAnalyzer({ roundDurationSeconds: 60 });
    const throwLeft = (t: number) => {
      analyzer.processFrame(makeGuardFrame(t - 100));
      analyzer.processFrame(extendLeftJab(t));
      analyzer.processFrame(makeGuardFrame(t + 150));
    };
    const throwRight = (t: number) => {
      analyzer.processFrame(makeGuardFrame(t - 100));
      analyzer.processFrame(extendRightCross(t));
      analyzer.processFrame(makeGuardFrame(t + 150));
    };

    analyzer.processFrame(makeGuardFrame(0));
    // 3-punch combo: 1000, 1400, 1900 (note 1900-1400=500ms <= 900)
    throwLeft(1000);
    throwRight(1400);
    throwLeft(1900);

    // 901ms gap after 1900 -> 2801 starts new 2-punch combo (2801, 3201)
    throwRight(2801);
    throwLeft(3201);

    // Isolated single shot at 5000
    throwLeft(5000);

    const tCombo = analyzer.getTelemetry(6000);
    expect(tCombo.totalPunches).toBe(6);
    expect(tCombo.comboCount).toBe(2);
    expect(tCombo.longestCombo).toBe(3);
    expect(tCombo.avgComboLength).toBe(2.5);
    expect(tCombo.singleShotRatio).toBe(0.167); // 1 / 6
    expect(
      tCombo.keyMoments?.some(
        (m) => m.type === 'flurry' && m.timestampSec === 1 && m.detail.includes('3-punch flurry'),
      ),
    ).toBe(true);

    // 2. Pause / maxFrameGapMs break prevents merging pre-pause and post-pause punches into a combo
    const gapAnalyzer = new BoxingAnalyzer({ roundDurationSeconds: 45 });
    gapAnalyzer.processFrame(makeGuardFrame(0));
    gapAnalyzer.processFrame(makeGuardFrame(900));
    gapAnalyzer.processFrame(extendLeftJab(1000));
    gapAnalyzer.processFrame(makeGuardFrame(1200));
    gapAnalyzer.notifyPause();
    gapAnalyzer.processFrame(makeGuardFrame(20_000)); // active time stays 1200ms
    gapAnalyzer.processFrame(makeGuardFrame(20_300));
    gapAnalyzer.processFrame(extendRightCross(20_400)); // active time 1600ms (400ms active diff, but paused!)
    gapAnalyzer.processFrame(makeGuardFrame(20_600));

    const gapTelemetry = gapAnalyzer.getTelemetry();
    expect(gapTelemetry.totalPunches).toBe(2);
    expect(gapTelemetry.comboCount).toBe(0);
    expect(gapTelemetry.longestCombo).toBe(1);
    expect(gapTelemetry.singleShotRatio).toBe(1);

    // 3. Single-shot streak (4+ consecutive single shots) emits 'single_shots' cue, cleared by a combo
    const singleAnalyzer = new BoxingAnalyzer({ roundDurationSeconds: 60 });
    singleAnalyzer.processFrame(makeGuardFrame(0));
    const singleTimestamps = [1000, 2200, 3400, 4600];
    for (const ts of singleTimestamps) {
      singleAnalyzer.processFrame(makeGuardFrame(ts - 100));
      singleAnalyzer.processFrame(extendLeftJab(ts));
      singleAnalyzer.processFrame(makeGuardFrame(ts + 150));
    }
    // Wait > 900ms after 4th single shot without lull (4600 + 1000 = 5600)
    singleAnalyzer.processFrame(makeGuardFrame(5200));
    const singleCueFrame = singleAnalyzer.processFrame(makeGuardFrame(5600));
    expect(
      singleCueFrame.some(
        (c) => c.category === 'lull' && c.issueKey === 'single_shots',
      ),
    ).toBe(true);

    // Throwing a 2-punch combo resets the single-shot streak
    singleAnalyzer.processFrame(makeGuardFrame(6000));
    singleAnalyzer.processFrame(extendLeftJab(6100));
    singleAnalyzer.processFrame(makeGuardFrame(6250));
    singleAnalyzer.processFrame(extendRightCross(6450));
    singleAnalyzer.processFrame(makeGuardFrame(6600));
    const afterComboCues = singleAnalyzer.processFrame(makeGuardFrame(7600));
    expect(afterComboCues.some((c) => c.issueKey === 'single_shots')).toBe(false);
  });

  it('classifies guard drops while punching vs idle, dominant side, late-round drops, and emits guard_drop_punching cue', () => {
    const analyzer = new BoxingAnalyzer({
      roundDurationSeconds: 30,
      guardDropDebounceMs: 450,
    });
    analyzer.processFrame(makeGuardFrame(0));
    analyzer.processFrame(makeGuardFrame(900));

    // Left jab at 1000 while right hand drops at 1100 (within 650ms) and stays down >= 450ms
    const jabWithRightDrop = makeGuardFrame(1000, {
      [POSE_LANDMARK.LEFT_ELBOW]: { x: 0.78, y: 0.36, z: -0.08, visibility: 1 },
      [POSE_LANDMARK.LEFT_WRIST]: { x: 0.94, y: 0.32, z: -0.15, visibility: 1 },
    });
    analyzer.processFrame(jabWithRightDrop);

    const rightDropFrame = (ts: number) =>
      makeGuardFrame(ts, {
        [POSE_LANDMARK.RIGHT_WRIST]: { x: 0.38, y: 0.58, z: 0, visibility: 1 },
      });
    analyzer.processFrame(rightDropFrame(1100));
    analyzer.processFrame(rightDropFrame(1400));
    const punchDropCues = analyzer.processFrame(rightDropFrame(1600));
    expect(
      punchDropCues.some(
        (c) =>
          c.category === 'guard' &&
          c.issueKey === 'right_guard_drop_punching' &&
          c.text.toLowerCase().includes('right hand dropped'),
      ),
    ).toBe(true);

    // Recover right hand at 1800 and keep active frames flowing (<= 1500ms gap)
    analyzer.processFrame(makeGuardFrame(1800));
    analyzer.processFrame(makeGuardFrame(2800));
    analyzer.processFrame(makeGuardFrame(3800));

    // Idle left drop at 5000 (not within 650ms of any right punch)
    const leftDropFrame = (ts: number) =>
      makeGuardFrame(ts, {
        [POSE_LANDMARK.LEFT_WRIST]: { x: 0.62, y: 0.58, z: 0, visibility: 1 },
      });
    analyzer.processFrame(leftDropFrame(5000));
    analyzer.processFrame(leftDropFrame(5500));
    analyzer.processFrame(makeGuardFrame(5700));
    analyzer.processFrame(makeGuardFrame(6700));

    // Late-round right drop in final 30% of 10s worked time (at 8000ms >= 7000ms) while throwing left jab
    analyzer.processFrame(makeGuardFrame(7800));
    analyzer.processFrame(extendLeftJab(7900));
    analyzer.processFrame(rightDropFrame(8000));
    analyzer.processFrame(rightDropFrame(8500));
    analyzer.processFrame(makeGuardFrame(9000));
    analyzer.processFrame(makeGuardFrame(10_000));

    const telemetry = analyzer.getTelemetry(10_000);
    expect(telemetry.guardDropCount).toBe(3);
    expect(telemetry.guardDropsWhilePunching).toBe(2);
    expect(telemetry.guardDropsIdle).toBe(1);
    expect(telemetry.leftGuardDropCount).toBe(1);
    expect(telemetry.rightGuardDropCount).toBe(2);
    expect(telemetry.dominantGuardDropSide).toBe('right');
    expect(telemetry.lateRoundGuardDrops).toBe(1);
    expect(
      telemetry.keyMoments?.some((m) => m.type === 'guard_habit'),
    ).toBe(true);
  });

  it('computes 3-phase pace curve (opening, mid, finish), post-combo head exits, post_combo_head cue, and keyMoments timeline', () => {
    const analyzer = new BoxingAnalyzer({ roundDurationSeconds: 30 });
    const feedGuard = (fromMs: number, toMs: number) => {
      for (let t = fromMs; t <= toMs; t += 1000) {
        analyzer.processFrame(makeGuardFrame(t));
      }
    };
    analyzer.processFrame(makeGuardFrame(0));
    feedGuard(1000, 1000);

    // Helper for punching with either static head or post-combo slip within 800ms
    const throwWithHead = (
      t: number,
      slipAfter: boolean,
      side: 'left' | 'right' = 'left',
    ): boolean => {
      analyzer.processFrame(makeGuardFrame(t - 100));
      analyzer.processFrame(side === 'left' ? extendLeftJab(t) : extendRightCross(t));
      analyzer.processFrame(makeGuardFrame(t + 150));
      if (slipAfter) {
        analyzer.processFrame(
          makeGuardFrame(t + 400, {
            [POSE_LANDMARK.NOSE]: { x: 0.545, y: 0.28, z: -0.05, visibility: 1 },
          }),
        );
        analyzer.processFrame(makeGuardFrame(t + 700));
        return false;
      }
      // Stay frozen on center line past 800ms
      analyzer.processFrame(makeGuardFrame(t + 400));
      const c1 = analyzer.processFrame(makeGuardFrame(t + 850));
      return c1.some(
        (c) => c.category === 'head_movement' && c.issueKey === 'post_combo_head',
      );
    };

    // Opening third [0..10s): 2 punches (12 PPM) — first slips, second freezes on center line!
    expect(throwWithHead(2000, true, 'left')).toBe(false);
    feedGuard(3700, 4000);
    expect(throwWithHead(5000, false, 'right')).toBe(true);
    feedGuard(6800, 9800);

    // Mid third [10s..20s): 1 punch (6 PPM) — freezes, then 5+s lull
    expect(throwWithHead(11_000, false, 'left')).toBe(true);
    feedGuard(12_800, 19_800);

    // Finish third [20s..30s]: 5 punches (30 PPM) — 3-punch flurry with slip + 2-punch combo with slip!
    analyzer.processFrame(makeGuardFrame(20_800));
    analyzer.processFrame(makeGuardFrame(21_900));
    analyzer.processFrame(extendLeftJab(22_000));
    analyzer.processFrame(makeGuardFrame(22_150));
    analyzer.processFrame(extendRightCross(22_400));
    analyzer.processFrame(makeGuardFrame(22_550));
    analyzer.processFrame(extendLeftJab(22_800));
    analyzer.processFrame(makeGuardFrame(22_950));
    // Slip right after the 3-punch flurry!
    analyzer.processFrame(
      makeGuardFrame(23_200, {
        [POSE_LANDMARK.NOSE]: { x: 0.45, y: 0.28, z: -0.05, visibility: 1 },
      }),
    );
    analyzer.processFrame(makeGuardFrame(23_500));
    feedGuard(24_500, 25_500);

    // 2-punch combo with slip at 26_000 & 26_400
    analyzer.processFrame(makeGuardFrame(25_900));
    analyzer.processFrame(extendLeftJab(26_000));
    analyzer.processFrame(makeGuardFrame(26_150));
    analyzer.processFrame(extendRightCross(26_400));
    analyzer.processFrame(makeGuardFrame(26_550));
    analyzer.processFrame(
      makeGuardFrame(26_800, {
        [POSE_LANDMARK.NOSE]: { x: 0.545, y: 0.28, z: -0.05, visibility: 1 },
      }),
    );
    feedGuard(27_800, 29_800);
    analyzer.processFrame(makeGuardFrame(30_000));

    const telemetry = analyzer.getTelemetry(30_000);
    expect(telemetry.totalPunches).toBe(8);
    expect(telemetry.openingPacePpm).toBe(12); // 2 punches in 10s
    expect(telemetry.midPacePpm).toBe(6); // 1 punch in 10s
    expect(telemetry.finishPacePpm).toBe(30); // 5 punches in 10s
    expect(telemetry.comboCount).toBe(2);
    expect(telemetry.longestCombo).toBe(3);
    // 5 exchanges total: 2000 (moved), 5000 (static), 11000 (static), 22000-22800 (moved), 26000-26400 (moved) -> 3/5 = 60%
    expect(telemetry.postComboHeadMovementPercent).toBe(60);

    const moments = telemetry.keyMoments ?? [];
    expect(moments.length).toBeLessThanOrEqual(6);
    expect(moments.some((m) => m.type === 'flurry')).toBe(true);
    expect(moments.some((m) => m.type === 'lull')).toBe(true);
    expect(moments.some((m) => m.type === 'strong_finish')).toBe(true);
    for (let i = 1; i < moments.length; i += 1) {
      expect(moments[i].timestampSec).toBeGreaterThanOrEqual(
        moments[i - 1].timestampSec,
      );
    }
  });

  it('clamps ultra-short-round PPM metrics <= 10000, deduplicates single late punching guard_habit moment, and preserves completed post-combo exchanges across notifyPause()', () => {
    // Repro 4a: 1 punch at t=16ms must clamp finishPacePpm/punchesPerMinute <= 10_000
    const shortAnalyzer = new BoxingAnalyzer({ roundDurationSeconds: 10 });
    shortAnalyzer.processFrame(makeGuardFrame(0));
    shortAnalyzer.processFrame(extendLeftJab(16));
    const shortTelemetry = shortAnalyzer.getTelemetry(16);
    expect(shortTelemetry.totalPunches).toBe(1);
    expect(shortTelemetry.punchesPerMinute).toBeLessThanOrEqual(10_000);
    expect(shortTelemetry.earlyHalfPpm).toBeLessThanOrEqual(10_000);
    expect(shortTelemetry.lateHalfPpm).toBeLessThanOrEqual(10_000);
    expect(shortTelemetry.openingPacePpm).toBeLessThanOrEqual(10_000);
    expect(shortTelemetry.midPacePpm).toBeLessThanOrEqual(10_000);
    expect(shortTelemetry.finishPacePpm).toBeLessThanOrEqual(10_000);

    // Repro 4b: single late-round punching guard drop emits only ONE guard_habit moment
    const singleLateDropAnalyzer = new BoxingAnalyzer({
      roundDurationSeconds: 10,
      guardDropDebounceMs: 450,
    });
    for (let t = 0; t <= 7000; t += 1000) {
      singleLateDropAnalyzer.processFrame(makeGuardFrame(t));
    }
    singleLateDropAnalyzer.processFrame(makeGuardFrame(7800));
    singleLateDropAnalyzer.processFrame(extendLeftJab(7900));
    const rightDrop = (ts: number) =>
      makeGuardFrame(ts, {
        [POSE_LANDMARK.RIGHT_WRIST]: { x: 0.38, y: 0.58, z: 0, visibility: 1 },
      });
    singleLateDropAnalyzer.processFrame(rightDrop(7950));
    singleLateDropAnalyzer.processFrame(rightDrop(8500));
    singleLateDropAnalyzer.processFrame(makeGuardFrame(9000));
    singleLateDropAnalyzer.processFrame(makeGuardFrame(10_000));

    const singleLateTelemetry = singleLateDropAnalyzer.getTelemetry(10_000);
    const guardHabitMoments = (singleLateTelemetry.keyMoments ?? []).filter(
      (m) => m.type === 'guard_habit',
    );
    expect(guardHabitMoments).toHaveLength(1);
    expect(guardHabitMoments[0].detail).toContain('while throwing left');

    // Repro 4c: notifyPause() after >=800ms static post-punch wait must NOT drop the static exchange
    const pauseAnalyzer = new BoxingAnalyzer({ roundDurationSeconds: 30 });
    pauseAnalyzer.processFrame(makeGuardFrame(0));
    // Exchange 1 at t=1000 -> slips head within 400ms (moved: true)
    pauseAnalyzer.processFrame(makeGuardFrame(900));
    pauseAnalyzer.processFrame(extendLeftJab(1000));
    pauseAnalyzer.processFrame(makeGuardFrame(1150));
    pauseAnalyzer.processFrame(
      makeGuardFrame(1400, {
        [POSE_LANDMARK.NOSE]: { x: 0.545, y: 0.28, z: -0.05, visibility: 1 },
      }),
    );
    pauseAnalyzer.processFrame(makeGuardFrame(1700));

    // Exchange 2 at t=2600 -> stays static on center line through t=3500 (900ms >= 800ms), then notifyPause()
    pauseAnalyzer.processFrame(makeGuardFrame(2500));
    pauseAnalyzer.processFrame(extendRightCross(2600));
    pauseAnalyzer.processFrame(makeGuardFrame(2800));
    pauseAnalyzer.processFrame(makeGuardFrame(3100));
    pauseAnalyzer.processFrame(makeGuardFrame(3500));
    pauseAnalyzer.notifyPause();

    const pauseTelemetry = pauseAnalyzer.getTelemetry();
    expect(pauseTelemetry.postComboHeadMovementPercent).toBe(50);
  });

  it('skips footwork heuristics cleanly when ankles are cropped waist-up or low visibility (< 0.45)', () => {
    const analyzer = new BoxingAnalyzer({ roundDurationSeconds: 60 });

    // 1. Cropped waist-up (visibility = 0.25 < 0.45 on ankles) for 6 seconds -> zero footwork cues & untracked
    for (let t = 0; t <= 6000; t += 200) {
      const result = analyzer.analyzeFrame(
        makeGuardFrame(t, {
          [POSE_LANDMARK.LEFT_ANKLE]: { x: 0.5, y: 0.92, z: 0, visibility: 0.25 },
          [POSE_LANDMARK.RIGHT_ANKLE]: { x: 0.5, y: 0.92, z: 0, visibility: 0.25 },
        }),
      );
      expect(result.footworkState).toBe('untracked');
      expect(result.cues.some((c) => c.category === 'footwork')).toBe(false);
    }

    // 2. Fewer than 5 tracked frames (< 15% of total frames) still stays 'untracked'
    for (let i = 1; i <= 3; i += 1) {
      analyzer.analyzeFrame(
        makeGuardFrame(6000 + i * 200, {
          [POSE_LANDMARK.LEFT_ANKLE]: { x: 0.61, y: 0.92, z: -0.08, visibility: 0.9 },
          [POSE_LANDMARK.RIGHT_ANKLE]: { x: 0.39, y: 0.92, z: 0.08, visibility: 0.9 },
        }),
      );
    }

    const telemetry = analyzer.getTelemetry(6600);
    expect(telemetry.footworkRating).toBe('untracked');
    expect(telemetry.footworkTrackedPercent).toBeLessThan(15);
    expect(telemetry.stanceBalancePercent).toBe(100);
    expect(telemetry.crossedFeetCount).toBe(0);
    expect(telemetry.flatFootedCount).toBe(0);
    expect(telemetry.detectedStance).toBe('unknown');
    expect(telemetry.keyMoments?.some((m) => m.type === 'footwork')).toBe(false);
  });

  it('detects narrow base and crossed feet (>= 400ms debounce, mirrored or normal), handles pause/gap resets, and tracks stanceBalancePercent', () => {
    const makeFootFrame = (
      ts: number,
      leftX: number,
      rightX: number,
      mirrored = false,
      bounceOffset = 0,
    ): PoseFrame => {
      const hipSign = mirrored ? -1 : 1;
      return makeGuardFrame(ts, {
        [POSE_LANDMARK.LEFT_SHOULDER]: { x: 0.5 + hipSign * 0.125, y: 0.4, z: 0, visibility: 1 },
        [POSE_LANDMARK.RIGHT_SHOULDER]: { x: 0.5 - hipSign * 0.125, y: 0.4, z: 0, visibility: 1 },
        [POSE_LANDMARK.LEFT_HIP]: { x: 0.5 + hipSign * 0.09, y: 0.68, z: 0, visibility: 1 },
        [POSE_LANDMARK.RIGHT_HIP]: { x: 0.5 - hipSign * 0.09, y: 0.68, z: 0, visibility: 1 },
        [POSE_LANDMARK.LEFT_KNEE]: { x: (0.5 + hipSign * 0.09 + leftX) / 2, y: 0.80, z: -0.04, visibility: 1 },
        [POSE_LANDMARK.RIGHT_KNEE]: { x: (0.5 - hipSign * 0.09 + rightX) / 2, y: 0.80, z: 0.04, visibility: 1 },
        [POSE_LANDMARK.LEFT_ANKLE]: { x: leftX, y: 0.94 + bounceOffset, z: -0.08, visibility: 1 },
        [POSE_LANDMARK.RIGHT_ANKLE]: { x: rightX, y: 0.94 - bounceOffset, z: 0.08, visibility: 1 },
      });
    };

    const analyzer = new BoxingAnalyzer({ roundDurationSeconds: 60 });
    // Solid wide base for 600ms (0, 200, 400, 600)
    for (let t = 0; t <= 600; t += 200) {
      const res = analyzer.analyzeFrame(makeFootFrame(t, 0.61, 0.39, false, (t % 400) * 0.0001));
      expect(res.footworkState).toBe('balanced');
      expect(res.cues.some((c) => c.issueKey === 'crossed_feet')).toBe(false);
    }

    // Brief 200ms narrow dip (< 400ms) -> must NOT count or cue
    expect(
      analyzer.analyzeFrame(makeFootFrame(800, 0.51, 0.49)).cues.some(
        (c) => c.issueKey === 'crossed_feet',
      ),
    ).toBe(false);
    expect(
      analyzer.analyzeFrame(makeFootFrame(1000, 0.61, 0.39)).footworkState,
    ).toBe('balanced');
    expect(analyzer.getTelemetry(1000).crossedFeetCount).toBe(0);

    // 250ms crossed feet before notifyPause() + 250ms after -> must NOT bridge across pause!
    analyzer.analyzeFrame(makeFootFrame(1200, 0.45, 0.55));
    analyzer.analyzeFrame(makeFootFrame(1450, 0.45, 0.55));
    analyzer.notifyPause();
    const afterPause = analyzer.analyzeFrame(makeFootFrame(10_000, 0.45, 0.55));
    expect(afterPause.cues.some((c) => c.issueKey === 'crossed_feet')).toBe(false);
    const afterPause2 = analyzer.analyzeFrame(makeFootFrame(10_250, 0.45, 0.55));
    expect(afterPause2.cues.some((c) => c.issueKey === 'crossed_feet')).toBe(false);
    analyzer.analyzeFrame(makeFootFrame(10_400, 0.61, 0.39));
    expect(analyzer.getTelemetry().crossedFeetCount).toBe(0);

    // Sustained crossover >= 400ms (left crosses past right: 0.43 vs 0.57)
    analyzer.analyzeFrame(makeFootFrame(10_600, 0.43, 0.57));
    analyzer.analyzeFrame(makeFootFrame(10_800, 0.43, 0.57));
    const crossedRes = analyzer.analyzeFrame(makeFootFrame(11_050, 0.43, 0.57));
    expect(crossedRes.footworkState).toBe('crossed');
    expect(
      crossedRes.cues.some(
        (c) => c.category === 'footwork' && c.issueKey === 'crossed_feet',
      ),
    ).toBe(true);

    // Recover wide base
    const recoveredRes = analyzer.analyzeFrame(makeFootFrame(11_250, 0.61, 0.39));
    expect(recoveredRes.footworkState).toBe('balanced');

    // Mirrored camera orientation: hipSign = -1, normal has leftX < rightX, crossover has leftX > rightX!
    const mirroredAnalyzer = new BoxingAnalyzer({ roundDurationSeconds: 60 });
    mirroredAnalyzer.analyzeFrame(makeFootFrame(0, 0.39, 0.61, true));
    mirroredAnalyzer.analyzeFrame(makeFootFrame(200, 0.39, 0.61, true));
    expect(mirroredAnalyzer.analyzeFrame(makeFootFrame(400, 0.39, 0.61, true)).footworkState).toBe('balanced');
    mirroredAnalyzer.analyzeFrame(makeFootFrame(600, 0.57, 0.43, true));
    mirroredAnalyzer.analyzeFrame(makeFootFrame(800, 0.57, 0.43, true));
    const mirrorCross = mirroredAnalyzer.analyzeFrame(makeFootFrame(1050, 0.57, 0.43, true));
    expect(mirrorCross.footworkState).toBe('crossed');
    expect(mirrorCross.cues.some((c) => c.issueKey === 'crossed_feet')).toBe(true);

    const telemetry = analyzer.getTelemetry();
    expect(telemetry.crossedFeetCount).toBe(1);
    expect(telemetry.stanceBalancePercent).toBeGreaterThan(0);
    expect(telemetry.stanceBalancePercent).toBeLessThan(100);
    expect(telemetry.keyMoments?.some((m) => m.type === 'footwork')).toBe(true);
  });

  it('detects flat-footed inactivity after ~4.5s with cooldown gating, ignores shoulder rotation during punches, and rates scale-invariant mobility', () => {
    // 1. Completely planted feet + punches (shoulder rotation) for 6s -> still flat-footed!
    const flatAnalyzer = new BoxingAnalyzer({ roundDurationSeconds: 60 });
    for (let t = 0; t <= 6000; t += 250) {
      const punchPhase = t === 2000 || t === 3500;
      const frame = makeGuardFrame(t, {
        // Simulate shoulder rotation during punches while ankles remain stationary
        [POSE_LANDMARK.LEFT_SHOULDER]: { x: punchPhase ? 0.60 : 0.625, y: 0.4, z: punchPhase ? -0.08 : 0, visibility: 1 },
        [POSE_LANDMARK.RIGHT_SHOULDER]: { x: punchPhase ? 0.40 : 0.375, y: 0.4, z: punchPhase ? 0.08 : 0, visibility: 1 },
        [POSE_LANDMARK.LEFT_ELBOW]: punchPhase ? { x: 0.78, y: 0.36, z: -0.08, visibility: 1 } : { x: 0.64, y: 0.51, z: -0.04, visibility: 1 },
        [POSE_LANDMARK.LEFT_WRIST]: punchPhase ? { x: 0.94, y: 0.32, z: -0.15, visibility: 1 } : { x: 0.56, y: 0.32, z: -0.09, visibility: 1 },
        [POSE_LANDMARK.LEFT_ANKLE]: { x: 0.61, y: 0.94, z: -0.08, visibility: 1 },
        [POSE_LANDMARK.RIGHT_ANKLE]: { x: 0.39, y: 0.94, z: 0.08, visibility: 1 },
      });
      const res = flatAnalyzer.analyzeFrame(frame);
      if (t < 4500) {
        expect(res.cues.some((c) => c.issueKey === 'flat_footed')).toBe(false);
      }
      if (t >= 4500) {
        expect(res.footworkState).toBe('flat');
        expect(res.cues.some((c) => c.issueKey === 'flat_footed')).toBe(true);
      }
    }
    const flatTelemetry = flatAnalyzer.getTelemetry(6000);
    // Debounced/cooldown-gated: counted once for the continuous flat stretch, not every frame
    expect(flatTelemetry.flatFootedCount).toBe(1);
    expect(flatTelemetry.footworkRating).toBe('flat');
    expect(flatTelemetry.keyMoments?.some((m) => m.type === 'footwork')).toBe(true);

    // 2. Scale-invariant active & sharp footwork across camera distances (scale=0.5 vs scale=2.0)
    const sharpSmall = new BoxingAnalyzer({ roundDurationSeconds: 60 });
    const sharpLarge = new BoxingAnalyzer({ roundDurationSeconds: 60 });
    for (let i = 0; i <= 30; i += 1) {
      const t = i * 200;
      const step = Math.sin((t / 600) * Math.PI) * 0.045;
      const bounce = Math.sin((t / 250) * Math.PI) * 0.015;
      sharpSmall.analyzeFrame(
        makeGuardFrame(
          t,
          {
            [POSE_LANDMARK.LEFT_ANKLE]: { x: 0.5 + (0.11 + step) * 0.5, y: 0.4 + (0.54 + bounce) * 0.5, z: -0.08 * 0.5, visibility: 1 },
            [POSE_LANDMARK.RIGHT_ANKLE]: { x: 0.5 + (-0.11 + step) * 0.5, y: 0.4 + (0.54 - bounce) * 0.5, z: 0.08 * 0.5, visibility: 1 },
          },
          0.5,
        ),
      );
      sharpLarge.analyzeFrame(
        makeGuardFrame(
          t,
          {
            [POSE_LANDMARK.LEFT_ANKLE]: { x: 0.5 + (0.11 + step) * 2, y: 0.4 + (0.54 + bounce) * 2, z: -0.08 * 2, visibility: 1 },
            [POSE_LANDMARK.RIGHT_ANKLE]: { x: 0.5 + (-0.11 + step) * 2, y: 0.4 + (0.54 - bounce) * 2, z: 0.08 * 2, visibility: 1 },
          },
          2,
        ),
      );
    }

    expect(sharpSmall.getTelemetry(6000).footworkRating).toBe('sharp');
    expect(sharpLarge.getTelemetry(6000).footworkRating).toBe('sharp');
    expect(sharpSmall.getTelemetry(6000).stanceBalancePercent).toBe(100);
  });

  it('infers orthodox, southpaw, switch, and unknown boxing stances from ankle z-stagger', () => {
    const runStanceFrames = (
      staggerFn: (idx: number) => { leftZ: number; rightZ: number },
    ) => {
      const analyzer = new BoxingAnalyzer({ roundDurationSeconds: 60 });
      for (let i = 0; i < 12; i += 1) {
        const { leftZ, rightZ } = staggerFn(i);
        analyzer.analyzeFrame(
          makeGuardFrame(i * 200, {
            [POSE_LANDMARK.LEFT_ANKLE]: { x: 0.61, y: 0.94, z: leftZ, visibility: 1 },
            [POSE_LANDMARK.RIGHT_ANKLE]: { x: 0.39, y: 0.94, z: rightZ, visibility: 1 },
          }),
        );
      }
      return analyzer.getTelemetry(2400).detectedStance;
    };

    expect(runStanceFrames(() => ({ leftZ: -0.09, rightZ: 0.08 }))).toBe('orthodox');
    expect(runStanceFrames(() => ({ leftZ: 0.08, rightZ: -0.09 }))).toBe('southpaw');
    expect(
      runStanceFrames((i) =>
        i < 6 ? { leftZ: -0.09, rightZ: 0.08 } : { leftZ: 0.08, rightZ: -0.09 },
      ),
    ).toBe('switch');
    expect(runStanceFrames(() => ({ leftZ: 0, rightZ: 0 }))).toBe('unknown');
  });

  it('preserves sharp/active footwork mobility across notifyPause(), frame gaps, and untracked waist-up gaps', () => {
    const feedSharpBouncing = (
      target: BoxingAnalyzer,
      startMs: number,
      endMs: number,
    ) => {
      for (let t = startMs; t <= endMs; t += 200) {
        const step = Math.sin((t / 600) * Math.PI) * 0.045;
        const bounce = Math.sin((t / 250) * Math.PI) * 0.015;
        target.analyzeFrame(
          makeGuardFrame(t, {
            [POSE_LANDMARK.LEFT_ANKLE]: { x: 0.61 + step, y: 0.94 + bounce, z: -0.09, visibility: 1 },
            [POSE_LANDMARK.RIGHT_ANKLE]: { x: 0.39 + step, y: 0.94 - bounce, z: 0.08, visibility: 1 },
          }),
        );
      }
    };

    // Repro 1a: 3s sharp bouncing -> notifyPause() must stay 'sharp', never flip to 'flat'
    const pauseAnalyzer = new BoxingAnalyzer({ roundDurationSeconds: 60 });
    feedSharpBouncing(pauseAnalyzer, 0, 3000);
    expect(pauseAnalyzer.getTelemetry().footworkRating).toBe('sharp');
    pauseAnalyzer.notifyPause();
    expect(pauseAnalyzer.getTelemetry().footworkRating).toBe('sharp');

    // Repro 1b: 2s sharp bouncing -> notifyPause() -> 8s waist-up untracked (22% tracked >= 15%) -> stays 'sharp'
    const waistUpFollowup = new BoxingAnalyzer({ roundDurationSeconds: 60 });
    feedSharpBouncing(waistUpFollowup, 0, 2000);
    waistUpFollowup.notifyPause();
    for (let t = 5000; t <= 12_400; t += 200) {
      waistUpFollowup.analyzeFrame(
        makeGuardFrame(t, {
          [POSE_LANDMARK.LEFT_ANKLE]: { x: 0.5, y: 0.9, z: 0, visibility: 0.1 },
          [POSE_LANDMARK.RIGHT_ANKLE]: { x: 0.5, y: 0.9, z: 0, visibility: 0.1 },
        }),
      );
    }
    expect(waistUpFollowup.getTelemetry().footworkRating).toBe('sharp');

    // Repro 1c: 2.5s sharp -> >1.5s tracking gap -> 2.5s sharp -> >500ms untracked gap -> stays 'sharp'
    const gapAnalyzer = new BoxingAnalyzer({ roundDurationSeconds: 60 });
    feedSharpBouncing(gapAnalyzer, 0, 2400);
    feedSharpBouncing(gapAnalyzer, 10_000, 12_400);
    for (let t = 13_000; t <= 14_000; t += 500) {
      gapAnalyzer.analyzeFrame(
        makeGuardFrame(t, {
          [POSE_LANDMARK.LEFT_ANKLE]: { x: 0.5, y: 0.9, z: 0, visibility: 0.1 },
          [POSE_LANDMARK.RIGHT_ANKLE]: { x: 0.5, y: 0.9, z: 0, visibility: 0.1 },
        }),
      );
    }
    expect(gapAnalyzer.getTelemetry().footworkRating).toBe('sharp');
  });

  it('normalizes untracked telemetry consistently when brief < 5 or < 15% ankle glimpses occur in a waist-up round', () => {
    const analyzer = new BoxingAnalyzer({ roundDurationSeconds: 60 });
    // 98 waist-up frames
    for (let i = 0; i < 98; i += 1) {
      analyzer.analyzeFrame(
        makeGuardFrame(i * 200, {
          [POSE_LANDMARK.LEFT_ANKLE]: { x: 0.5, y: 0.9, z: 0, visibility: 0.2 },
          [POSE_LANDMARK.RIGHT_ANKLE]: { x: 0.5, y: 0.9, z: 0, visibility: 0.2 },
        }),
      );
    }
    // 2 noisy crossed-ankle frames (2% of round, 500ms apart >= 400ms debounce)
    for (const ts of [19_600, 20_100]) {
      analyzer.analyzeFrame(
        makeGuardFrame(ts, {
          [POSE_LANDMARK.LEFT_ANKLE]: { x: 0.45, y: 0.92, z: -0.09, visibility: 0.9 },
          [POSE_LANDMARK.RIGHT_ANKLE]: { x: 0.55, y: 0.92, z: 0.09, visibility: 0.9 },
        }),
      );
    }

    const telemetry = analyzer.getTelemetry(20_100);
    expect(telemetry.footworkRating).toBe('untracked');
    expect(telemetry.footworkTrackedPercent).toBe(2);
    expect(telemetry.stanceBalancePercent).toBe(100);
    expect(telemetry.crossedFeetCount).toBe(0);
    expect(telemetry.flatFootedCount).toBe(0);
    expect(telemetry.detectedStance).toBe('unknown');
    expect(telemetry.keyMoments?.some((m) => m.type === 'footwork')).toBe(false);
  });

  it('calibrates guardThresholdY for realistic MediaPipe wrist-at-palm anatomy without false guard drops while catching chest/waist drops', () => {
    const analyzer = new BoxingAnalyzer({
      roundDurationSeconds: 60,
      guardDropDebounceMs: 450,
    });

    // Nose at y=0.28, shoulder at y=0.40, shoulderWidth=0.25 -> chinY=0.334, threshold = max(0.394, 0.44) = 0.44.
    // Realistic high guard: knuckles at cheek means wrists (base of palm) sit around y=0.425 (slightly below shoulder line, < 0.44).
    for (let t = 0; t <= 2000; t += 200) {
      const cues = analyzer.processFrame(
        makeGuardFrame(t, {
          [POSE_LANDMARK.LEFT_WRIST]: { x: 0.56, y: 0.425, z: -0.09, visibility: 1 },
          [POSE_LANDMARK.RIGHT_WRIST]: { x: 0.44, y: 0.425, z: -0.09, visibility: 1 },
        }),
      );
      expect(cues.some((c) => c.category === 'guard')).toBe(false);
    }
    expect(analyzer.getTelemetry(2000).guardDropCount).toBe(0);
    expect(analyzer.getTelemetry(2000).guardDisciplinePercent).toBe(100);

    // Real chest-level drop (y=0.49 > 0.44) sustained >= 450ms triggers left_guard_drop
    const chestDrop = (ts: number) =>
      makeGuardFrame(ts, {
        [POSE_LANDMARK.LEFT_WRIST]: { x: 0.58, y: 0.49, z: -0.04, visibility: 1 },
      });
    expect(analyzer.processFrame(chestDrop(2200)).some((c) => c.category === 'guard')).toBe(false);
    expect(analyzer.processFrame(chestDrop(2500)).some((c) => c.category === 'guard')).toBe(false);
    const dropCues = analyzer.processFrame(chestDrop(2700));
    expect(
      dropCues.some(
        (c) => c.category === 'guard' && c.issueKey === 'left_guard_drop',
      ),
    ).toBe(true);
    expect(analyzer.getTelemetry(2700).leftGuardDropCount).toBe(1);
  });

  it('detects front-facing camera straight (-z) punches and hooks with retraction hysteresis preventing double-counts', () => {
    const analyzer = new BoxingAnalyzer({ roundDurationSeconds: 60 });
    analyzer.processFrame(makeGuardFrame(0));

    // 1. Foreshortened front-facing left straight toward camera (reachRatio=0.99 < 1.05, wrist.z=-0.24 < -0.045, forwardZSpeed=6.0 >= 1.2)
    const frontStraight = (ts: number, z = -0.24) =>
      makeGuardFrame(ts, {
        [POSE_LANDMARK.LEFT_ELBOW]: { x: 0.61, y: 0.38, z: -0.13, visibility: 1 },
        [POSE_LANDMARK.LEFT_WRIST]: { x: 0.58, y: 0.36, z, visibility: 1 },
      });

    analyzer.processFrame(frontStraight(100, -0.24));
    expect(analyzer.getTelemetry(100).leftPunches).toBe(1);

    // Hold extended + slight forward jitter + halfway retraction (elbow & wrist halfway back, still < -0.10*SW) -> must NOT double-count
    analyzer.processFrame(frontStraight(150, -0.26));
    analyzer.processFrame(frontStraight(350, -0.24));
    analyzer.processFrame(
      makeGuardFrame(550, {
        [POSE_LANDMARK.LEFT_ELBOW]: { x: 0.61, y: 0.38, z: -0.06, visibility: 1 },
        [POSE_LANDMARK.LEFT_WRIST]: { x: 0.58, y: 0.36, z: -0.12, visibility: 1 },
      }),
    );
    analyzer.processFrame(frontStraight(600, -0.25));
    expect(analyzer.getTelemetry(600).leftPunches).toBe(1);

    // Retract fully back to guard, then throw a 2nd front-facing straight
    analyzer.processFrame(makeGuardFrame(800));
    analyzer.processFrame(frontStraight(900, -0.24));
    expect(analyzer.getTelemetry(900).leftPunches).toBe(2);
    analyzer.processFrame(makeGuardFrame(1100));

    // 2. Front-facing right hook (reachRatio=0.84 <= 0.90, elbowAngleDeg ~ 114 >= 100, wrist.z=-0.21 < -0.045)
    const frontHook = (ts: number, z = -0.21) =>
      makeGuardFrame(ts, {
        [POSE_LANDMARK.RIGHT_ELBOW]: { x: 0.31, y: 0.40, z: -0.10, visibility: 1 },
        [POSE_LANDMARK.RIGHT_WRIST]: { x: 0.38, y: 0.39, z, visibility: 1 },
      });

    analyzer.processFrame(frontHook(1200, -0.21));
    expect(analyzer.getTelemetry(1200).rightPunches).toBe(1);

    // Hold hook extended (even though reachRatio <= 0.90) with slight forward jitter -> must NOT double-count
    analyzer.processFrame(frontHook(1250, -0.23));
    analyzer.processFrame(frontHook(1450, -0.21));
    expect(analyzer.getTelemetry(1450).rightPunches).toBe(1);

    // Retract z past -0.10*shoulderWidth (-0.025) -> resets hysteresis so next hook counts
    analyzer.processFrame(frontHook(1600, -0.02));
    analyzer.processFrame(frontHook(1700, -0.22));
    expect(analyzer.getTelemetry(1700).rightPunches).toBe(2);
    analyzer.processFrame(makeGuardFrame(1900));

    // 3. Slow forward drift (< 1.2 * shoulderWidth/s) must NOT count
    analyzer.processFrame(makeGuardFrame(2000));
    analyzer.processFrame(frontStraight(3000, -0.20)); // dz=0.11 over 1s -> 0.44 * SW/s < 1.2
    expect(analyzer.getTelemetry(3000).totalPunches).toBe(4);

    // 4. Classic lateral punch with wrist.z=0 stays extended while held out with lateral jitter
    const lateralZeroZ = (ts: number, x = 0.94) =>
      makeGuardFrame(ts, {
        [POSE_LANDMARK.LEFT_ELBOW]: { x: 0.78, y: 0.36, z: 0, visibility: 1 },
        [POSE_LANDMARK.LEFT_WRIST]: { x, y: 0.32, z: 0, visibility: 1 },
      });
    analyzer.processFrame(makeGuardFrame(3200));
    analyzer.processFrame(lateralZeroZ(3300, 0.92));
    expect(analyzer.getTelemetry(3300).leftPunches).toBe(3);
    analyzer.processFrame(lateralZeroZ(3350, 0.97));
    expect(analyzer.getTelemetry(3350).leftPunches).toBe(3);
  });

  it('emits left_guard_drop_punching, left_heavy/right_heavy hand imbalance, and combo_flurry praise cues', () => {
    const analyzer = new BoxingAnalyzer({
      roundDurationSeconds: 60,
      guardDropDebounceMs: 450,
    });
    analyzer.processFrame(makeGuardFrame(0));

    // 1. Left hand drops while throwing right cross -> left_guard_drop_punching
    analyzer.processFrame(makeGuardFrame(200));
    analyzer.processFrame(extendRightCross(300));
    const leftDrop = (ts: number) =>
      makeGuardFrame(ts, {
        [POSE_LANDMARK.LEFT_WRIST]: { x: 0.62, y: 0.58, z: 0, visibility: 1 },
      });
    analyzer.processFrame(leftDrop(400));
    analyzer.processFrame(leftDrop(700));
    const leftPunchDropCues = analyzer.processFrame(leftDrop(900));
    expect(
      leftPunchDropCues.some(
        (c) =>
          c.category === 'guard' &&
          c.issueKey === 'left_guard_drop_punching' &&
          c.text.toLowerCase().includes('left hand dropped'),
      ),
    ).toBe(true);

    // Recover and reset for hand imbalance + combo_flurry test
    const comboAnalyzer = new BoxingAnalyzer({ roundDurationSeconds: 60 });
    comboAnalyzer.processFrame(makeGuardFrame(0));

    const throwPunch = (ts: number, side: 'left' | 'right') => {
      comboAnalyzer.processFrame(makeGuardFrame(ts - 100));
      const cues = comboAnalyzer.processFrame(
        side === 'left' ? extendLeftJab(ts) : extendRightCross(ts),
      );
      comboAnalyzer.processFrame(makeGuardFrame(ts + 120));
      return cues;
    };

    // 5 left jabs (< 6 total) -> no left_heavy yet
    for (let i = 0; i < 5; i += 1) {
      const cues = throwPunch(1000 + i * 1100, 'left');
      expect(cues.some((c) => c.issueKey === 'left_heavy')).toBe(false);
    }

    // 6th left jab -> 6/6 = 100% >= 80% -> emits left_heavy (medium priority, lull category)
    const sixthCues = throwPunch(6500, 'left');
    expect(
      sixthCues.some(
        (c) =>
          c.issueKey === 'left_heavy' &&
          c.category === 'lull' &&
          c.priority === 'medium',
      ),
    ).toBe(true);

    // Mix in 2 right crosses (last 8 = 6L/2R = 75% < 80%) -> clears left_heavy
    throwPunch(7600, 'right');
    const balancedCues = throwPunch(8700, 'right');
    expect(balancedCues.some((c) => c.issueKey === 'left_heavy')).toBe(false);

    // 3-punch flurry within <=900ms (9800, 10150, 10500) -> combo_flurry fires on exact 3rd punch frame
    const p1Cues = throwPunch(9800, 'left');
    const p2Cues = throwPunch(10_150, 'right');
    expect(p1Cues.some((c) => c.issueKey === 'combo_flurry')).toBe(false);
    expect(p2Cues.some((c) => c.issueKey === 'combo_flurry')).toBe(false);
    const p3Cues = throwPunch(10_500, 'left');
    expect(
      p3Cues.some(
        (c) =>
          c.issueKey === 'combo_flurry' &&
          c.category === 'positive' &&
          c.priority === 'medium',
      ),
    ).toBe(true);
    // Non-punch frame after flurry does not re-emit combo_flurry
    expect(
      comboAnalyzer.processFrame(makeGuardFrame(10_750)).some(
        (c) => c.issueKey === 'combo_flurry',
      ),
    ).toBe(false);

    // Right-heavy imbalance (throw 6 consecutive rights -> last 8 has >= 7R? Let's throw 7 rights so 7/8 = 87.5% -> right_heavy)
    let sawRightHeavy = false;
    for (let i = 0; i < 7; i += 1) {
      const cues = throwPunch(11_800 + i * 1100, 'right');
      if (cues.some((c) => c.issueKey === 'right_heavy' && c.category === 'lull')) {
        sawRightHeavy = true;
      }
    }
    expect(sawRightHeavy).toBe(true);
  });
});
