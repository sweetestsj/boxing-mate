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
    expect(Number.isFinite(telemetry.punchesPerMinute)).toBe(true);
    expect(Number.isFinite(telemetry.earlyHalfPpm)).toBe(true);
    expect(Number.isFinite(telemetry.lateHalfPpm)).toBe(true);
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
    });
  });
});
