import {
  POSE_LANDMARK,
  type PoseFrame,
  type PoseLandmark,
  type PunchSide,
} from '../core/types';

interface ScheduledPunch {
  startMs: number;
  side: PunchSide;
}

const CYCLE_DURATION_MS = 18_000;
const PUNCH_EXTEND_MS = 110;
const PUNCH_HOLD_MS = 60;
const PUNCH_RETRACT_MS = 150;
const PUNCH_TOTAL_MS = PUNCH_EXTEND_MS + PUNCH_HOLD_MS + PUNCH_RETRACT_MS;

const GUARD_DROP_START_MS = 7_900;
const GUARD_DROP_END_MS = 9_300;

const CHOREOGRAPHY_PUNCHES: readonly ScheduledPunch[] = [
  { startMs: 1_000, side: 'left' },
  { startMs: 2_000, side: 'right' },
  { startMs: 3_100, side: 'left' },
  { startMs: 4_200, side: 'right' },
  { startMs: 5_400, side: 'left' },
  { startMs: 6_600, side: 'right' },
  { startMs: 9_800, side: 'left' },
  { startMs: 10_600, side: 'right' },
  { startMs: 17_200, side: 'right' },
];

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function getPunchExtensionFactor(cycleMs: number, side: PunchSide): number {
  for (const punch of CHOREOGRAPHY_PUNCHES) {
    if (punch.side !== side) {
      continue;
    }
    const localMs = cycleMs - punch.startMs;
    if (localMs < 0 || localMs > PUNCH_TOTAL_MS) {
      continue;
    }
    if (localMs <= PUNCH_EXTEND_MS) {
      return clamp01(localMs / PUNCH_EXTEND_MS);
    }
    if (localMs <= PUNCH_EXTEND_MS + PUNCH_HOLD_MS) {
      return 1;
    }
    const retractProgress =
      (localMs - PUNCH_EXTEND_MS - PUNCH_HOLD_MS) / PUNCH_RETRACT_MS;
    return clamp01(1 - retractProgress);
  }
  return 0;
}

/**
 * Deterministic synthetic 33-landmark shadowboxing generator for Demo Mode.
 * Produces alternating jabs/crosses, head slips, a realistic left guard drop (~8s),
 * and a 5.6s lull (~11.2s–16.8s) so every live coaching cue and scorecard metric
 * can be exercised without a physical camera.
 */
export class DemoPoseGenerator {
  generateFrame(timestampMs: number, elapsedActiveMs: number): PoseFrame {
    const safeElapsed = Math.max(0, Number.isFinite(elapsedActiveMs) ? elapsedActiveMs : 0);
    const cycleMs = safeElapsed % CYCLE_DURATION_MS;

    const bounceY = Math.sin((safeElapsed / 240) * Math.PI) * 0.008;
    const slipX = Math.sin((safeElapsed / 650) * Math.PI) * 0.032;
    const bobY = Math.cos((safeElapsed / 520) * Math.PI) * 0.012;

    const centerX = 0.5;
    const shoulderY = 0.40 + bounceY;
    const shoulderHalfSpan = 0.125;

    const noseX = centerX + slipX;
    const noseY = 0.27 + bounceY + bobY;

    const landmarks: PoseLandmark[] = Array.from({ length: 33 }, () => ({
      x: centerX,
      y: shoulderY + 0.1,
      z: 0,
      visibility: 0.99,
    }));

    landmarks[POSE_LANDMARK.NOSE] = {
      x: noseX,
      y: noseY,
      z: -0.06,
      visibility: 0.99,
    };
    landmarks[POSE_LANDMARK.LEFT_EYE] = {
      x: noseX + 0.022,
      y: noseY - 0.022,
      z: -0.055,
      visibility: 0.99,
    };
    landmarks[POSE_LANDMARK.RIGHT_EYE] = {
      x: noseX - 0.022,
      y: noseY - 0.022,
      z: -0.055,
      visibility: 0.99,
    };
    landmarks[POSE_LANDMARK.LEFT_EAR] = {
      x: noseX + 0.055,
      y: noseY - 0.005,
      z: -0.01,
      visibility: 0.99,
    };
    landmarks[POSE_LANDMARK.RIGHT_EAR] = {
      x: noseX - 0.055,
      y: noseY - 0.005,
      z: -0.01,
      visibility: 0.99,
    };

    const leftShoulder: PoseLandmark = {
      x: centerX + shoulderHalfSpan,
      y: shoulderY,
      z: 0,
      visibility: 0.99,
    };
    const rightShoulder: PoseLandmark = {
      x: centerX - shoulderHalfSpan,
      y: shoulderY,
      z: 0,
      visibility: 0.99,
    };
    landmarks[POSE_LANDMARK.LEFT_SHOULDER] = leftShoulder;
    landmarks[POSE_LANDMARK.RIGHT_SHOULDER] = rightShoulder;

    landmarks[POSE_LANDMARK.LEFT_HIP] = {
      x: centerX + 0.095,
      y: 0.68 + bounceY * 0.5,
      z: 0,
      visibility: 0.99,
    };
    landmarks[POSE_LANDMARK.RIGHT_HIP] = {
      x: centerX - 0.095,
      y: 0.68 + bounceY * 0.5,
      z: 0,
      visibility: 0.99,
    };

    // Left arm (guard + jab + scheduled guard drop)
    const leftExt = getPunchExtensionFactor(cycleMs, 'left');
    const inLeftGuardDrop =
      cycleMs >= GUARD_DROP_START_MS && cycleMs <= GUARD_DROP_END_MS;

    const leftGuardElbow: PoseLandmark = {
      x: centerX + 0.145,
      y: shoulderY + 0.11,
      z: -0.04,
      visibility: 0.99,
    };
    const leftGuardWrist: PoseLandmark = {
      x: centerX + 0.065,
      y: inLeftGuardDrop ? shoulderY + 0.17 : shoulderY - 0.08,
      z: inLeftGuardDrop ? -0.01 : -0.09,
      visibility: 0.99,
    };

    landmarks[POSE_LANDMARK.LEFT_ELBOW] = {
      x: lerp(leftGuardElbow.x, centerX + 0.28, leftExt),
      y: lerp(leftGuardElbow.y, shoulderY - 0.04, leftExt),
      z: lerp(leftGuardElbow.z, -0.11, leftExt),
      visibility: 0.99,
    };
    landmarks[POSE_LANDMARK.LEFT_WRIST] = {
      x: lerp(leftGuardWrist.x, centerX + 0.44, leftExt),
      y: lerp(leftGuardWrist.y, shoulderY - 0.07, leftExt),
      z: lerp(leftGuardWrist.z, -0.22, leftExt),
      visibility: 0.99,
    };

    // Right arm (guard + cross)
    const rightExt = getPunchExtensionFactor(cycleMs, 'right');
    const rightGuardElbow: PoseLandmark = {
      x: centerX - 0.145,
      y: shoulderY + 0.11,
      z: -0.04,
      visibility: 0.99,
    };
    const rightGuardWrist: PoseLandmark = {
      x: centerX - 0.065,
      y: shoulderY - 0.08,
      z: -0.09,
      visibility: 0.99,
    };

    landmarks[POSE_LANDMARK.RIGHT_ELBOW] = {
      x: lerp(rightGuardElbow.x, centerX - 0.28, rightExt),
      y: lerp(rightGuardElbow.y, shoulderY - 0.04, rightExt),
      z: lerp(rightGuardElbow.z, -0.11, rightExt),
      visibility: 0.99,
    };
    landmarks[POSE_LANDMARK.RIGHT_WRIST] = {
      x: lerp(rightGuardWrist.x, centerX - 0.44, rightExt),
      y: lerp(rightGuardWrist.y, shoulderY - 0.07, rightExt),
      z: lerp(rightGuardWrist.z, -0.22, rightExt),
      visibility: 0.99,
    };

    return {
      timestampMs,
      landmarks,
    };
  }
}

/**
 * Renders the synthetic Demo Mode shadowboxer silhouette cleanly onto a canvas.
 */
export function renderDemoBoxerScene(
  ctx: CanvasRenderingContext2D,
  landmarks: readonly PoseLandmark[],
  width: number,
  height: number,
): void {
  ctx.clearRect(0, 0, width, height);

  // Subtle matte ring backdrop
  ctx.fillStyle = '#0f131a';
  ctx.fillRect(0, 0, width, height);

  // Ring rope reference lines
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
  ctx.lineWidth = 2;
  for (const ratio of [0.32, 0.52, 0.72]) {
    ctx.beginPath();
    ctx.moveTo(0, height * ratio);
    ctx.lineTo(width, height * ratio);
    ctx.stroke();
  }

  const nose = landmarks[POSE_LANDMARK.NOSE];
  const ls = landmarks[POSE_LANDMARK.LEFT_SHOULDER];
  const rs = landmarks[POSE_LANDMARK.RIGHT_SHOULDER];
  const lh = landmarks[POSE_LANDMARK.LEFT_HIP];
  const rh = landmarks[POSE_LANDMARK.RIGHT_HIP];

  if (!nose || !ls || !rs || !lh || !rh) {
    return;
  }

  // Torso polygon
  ctx.fillStyle = '#1e2530';
  ctx.strokeStyle = '#364152';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo((1 - ls.x) * width, ls.y * height);
  ctx.lineTo((1 - rs.x) * width, rs.y * height);
  ctx.lineTo((1 - rh.x) * width, rh.y * height);
  ctx.lineTo((1 - lh.x) * width, lh.y * height);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Head silhouette
  const headRadius = Math.max(18, Math.abs(ls.x - rs.x) * width * 0.28);
  ctx.fillStyle = '#27303f';
  ctx.beginPath();
  ctx.arc((1 - nose.x) * width, nose.y * height, headRadius, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
}
