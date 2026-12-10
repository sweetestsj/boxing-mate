import {
  FilesetResolver,
  PoseLandmarker,
  type PoseLandmarkerResult,
} from '@mediapipe/tasks-vision';
import { POSE_LANDMARK, type PoseFrame, type PoseLandmark } from '../core/types';

export const DEFAULT_MEDIAPIPE_WASM_PATH =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.3.0/wasm';
export const DEFAULT_POSE_MODEL_PATH =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

export type PoseTrackerStatus = 'uninitialized' | 'loading' | 'ready' | 'error';

export interface PoseLandmarkerLike {
  detectForVideo(
    videoFrame: HTMLVideoElement,
    timestampMs: number,
  ): PoseLandmarkerResult;
  close(): void;
}

export interface PoseTrackerOptions {
  wasmBasePath?: string;
  modelAssetPath?: string;
  createLandmarker?: () => Promise<PoseLandmarkerLike>;
}

const UPPER_BODY_CONNECTIONS: ReadonlyArray<readonly [number, number]> = [
  [POSE_LANDMARK.LEFT_SHOULDER, POSE_LANDMARK.RIGHT_SHOULDER],
  [POSE_LANDMARK.LEFT_SHOULDER, POSE_LANDMARK.LEFT_ELBOW],
  [POSE_LANDMARK.LEFT_ELBOW, POSE_LANDMARK.LEFT_WRIST],
  [POSE_LANDMARK.RIGHT_SHOULDER, POSE_LANDMARK.RIGHT_ELBOW],
  [POSE_LANDMARK.RIGHT_ELBOW, POSE_LANDMARK.RIGHT_WRIST],
  [POSE_LANDMARK.LEFT_SHOULDER, POSE_LANDMARK.LEFT_HIP],
  [POSE_LANDMARK.RIGHT_SHOULDER, POSE_LANDMARK.RIGHT_HIP],
  [POSE_LANDMARK.LEFT_HIP, POSE_LANDMARK.RIGHT_HIP],
];

const LOWER_BODY_CONNECTIONS: ReadonlyArray<readonly [number, number]> = [
  [POSE_LANDMARK.LEFT_HIP, POSE_LANDMARK.LEFT_KNEE],
  [POSE_LANDMARK.LEFT_KNEE, POSE_LANDMARK.LEFT_ANKLE],
  [POSE_LANDMARK.RIGHT_HIP, POSE_LANDMARK.RIGHT_KNEE],
  [POSE_LANDMARK.RIGHT_KNEE, POSE_LANDMARK.RIGHT_ANKLE],
];

function isOverlayLandmarkVisible(lm: PoseLandmark | undefined): lm is PoseLandmark {
  return Boolean(
    lm &&
      Number.isFinite(lm.x) &&
      Number.isFinite(lm.y) &&
      (lm.visibility === undefined || lm.visibility >= 0.35),
  );
}

async function defaultCreateLandmarker(
  wasmBasePath: string,
  modelAssetPath: string,
): Promise<PoseLandmarkerLike> {
  const vision = await FilesetResolver.forVisionTasks(wasmBasePath);
  try {
    return await PoseLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath,
        delegate: 'GPU',
      },
      runningMode: 'VIDEO',
      numPoses: 1,
      minPoseDetectionConfidence: 0.5,
      minPosePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });
  } catch {
    return PoseLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath,
        delegate: 'CPU',
      },
      runningMode: 'VIDEO',
      numPoses: 1,
      minPoseDetectionConfidence: 0.5,
      minPosePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });
  }
}

export interface CameraStreamResult {
  stream: MediaStream | null;
  errorMessage: string | null;
}

/**
 * Requests a portrait-friendly front camera `MediaStream` with clear fallback guidance.
 */
export async function requestCameraStream(
  mediaDevices?: Pick<MediaDevices, 'getUserMedia'>,
): Promise<CameraStreamResult> {
  const devices =
    mediaDevices ??
    (typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined);

  if (!devices || typeof devices.getUserMedia !== 'function') {
    return {
      stream: null,
      errorMessage:
        'Camera capture is unavailable in this browser. Switch to Demo Mode or Replay Mode to train now.',
    };
  }

  try {
    const stream = await devices.getUserMedia({
      video: {
        facingMode: 'user',
        width: { ideal: 720 },
        height: { ideal: 1280 },
      },
      audio: false,
    });
    return { stream, errorMessage: null };
  } catch (err) {
    const name =
      err instanceof Error ? err.name : typeof err === 'object' && err ? (err as { name?: string }).name : '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return {
        stream: null,
        errorMessage:
          'Camera permission denied. Enable camera access in browser settings or switch to Demo Mode.',
      };
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return {
        stream: null,
        errorMessage:
          'No camera detected on this device. Switch to Demo Mode or upload a round video in Replay Mode.',
      };
    }
    return {
      stream: null,
      errorMessage:
        'Unable to start camera stream. Switch to Demo Mode to train immediately.',
    };
  }
}

/**
 * Draws a subtle boxing-focused pose skeleton overlay onto a 2D canvas.
 */
export function drawPoseOverlay(
  ctx: CanvasRenderingContext2D,
  landmarks: readonly PoseLandmark[],
  width: number,
  height: number,
  mirrored = true,
  clearCanvas = true,
): void {
  if (clearCanvas) {
    ctx.clearRect(0, 0, width, height);
  }
  if (!landmarks || landmarks.length === 0) {
    return;
  }

  const projectX = (x: number) => (mirrored ? 1 - x : x) * width;
  const projectY = (y: number) => y * height;

  ctx.save();
  ctx.strokeStyle = 'rgba(244, 246, 248, 0.65)';
  ctx.lineWidth = 3;
  ctx.lineCap = 'round';

  for (const [startIdx, endIdx] of UPPER_BODY_CONNECTIONS) {
    const a = landmarks[startIdx];
    const b = landmarks[endIdx];
    if (!a || !b) {
      continue;
    }
    if (
      (a.visibility !== undefined && a.visibility < 0.35) ||
      (b.visibility !== undefined && b.visibility < 0.35)
    ) {
      continue;
    }
    ctx.beginPath();
    ctx.moveTo(projectX(a.x), projectY(a.y));
    ctx.lineTo(projectX(b.x), projectY(b.y));
    ctx.stroke();
  }

  // Subtle lower-body skeleton connections (hip -> knee -> ankle) when visible
  ctx.strokeStyle = 'rgba(244, 246, 248, 0.42)';
  ctx.lineWidth = 2.5;
  for (const [startIdx, endIdx] of LOWER_BODY_CONNECTIONS) {
    const a = landmarks[startIdx];
    const b = landmarks[endIdx];
    if (!isOverlayLandmarkVisible(a) || !isOverlayLandmarkVisible(b)) {
      continue;
    }
    ctx.beginPath();
    ctx.moveTo(projectX(a.x), projectY(a.y));
    ctx.lineTo(projectX(b.x), projectY(b.y));
    ctx.stroke();
  }

  // Subtle ankle base line when both ankles are visible
  const leftAnkle = landmarks[POSE_LANDMARK.LEFT_ANKLE];
  const rightAnkle = landmarks[POSE_LANDMARK.RIGHT_ANKLE];
  if (isOverlayLandmarkVisible(leftAnkle) && isOverlayLandmarkVisible(rightAnkle)) {
    ctx.strokeStyle = 'rgba(16, 185, 129, 0.48)';
    ctx.lineWidth = 2;
    if (typeof ctx.setLineDash === 'function') {
      ctx.setLineDash([5, 4]);
    }
    ctx.beginPath();
    ctx.moveTo(projectX(leftAnkle.x), projectY(leftAnkle.y));
    ctx.lineTo(projectX(rightAnkle.x), projectY(rightAnkle.y));
    ctx.stroke();
    if (typeof ctx.setLineDash === 'function') {
      ctx.setLineDash([]);
    }
  }

  const keyJoints = [
    POSE_LANDMARK.NOSE,
    POSE_LANDMARK.LEFT_SHOULDER,
    POSE_LANDMARK.RIGHT_SHOULDER,
    POSE_LANDMARK.LEFT_ELBOW,
    POSE_LANDMARK.RIGHT_ELBOW,
  ];
  ctx.fillStyle = '#f4f6f8';
  for (const idx of keyJoints) {
    const pt = landmarks[idx];
    if (!isOverlayLandmarkVisible(pt)) {
      continue;
    }
    ctx.beginPath();
    ctx.arc(projectX(pt.x), projectY(pt.y), 4.5, 0, Math.PI * 2);
    ctx.fill();
  }

  // Subtle lower-body joint dots (knees & ankles)
  ctx.fillStyle = 'rgba(244, 246, 248, 0.72)';
  for (const idx of [
    POSE_LANDMARK.LEFT_KNEE,
    POSE_LANDMARK.RIGHT_KNEE,
    POSE_LANDMARK.LEFT_ANKLE,
    POSE_LANDMARK.RIGHT_ANKLE,
  ]) {
    const pt = landmarks[idx];
    if (!isOverlayLandmarkVisible(pt)) {
      continue;
    }
    ctx.beginPath();
    ctx.arc(projectX(pt.x), projectY(pt.y), 3.5, 0, Math.PI * 2);
    ctx.fill();
  }

  // Highlight gloves / wrists in boxing crimson
  ctx.fillStyle = '#e11d48';
  for (const idx of [POSE_LANDMARK.LEFT_WRIST, POSE_LANDMARK.RIGHT_WRIST]) {
    const wrist = landmarks[idx];
    if (!isOverlayLandmarkVisible(wrist)) {
      continue;
    }
    ctx.beginPath();
    ctx.arc(projectX(wrist.x), projectY(wrist.y), 7, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

/**
 * MediaPipe `@mediapipe/tasks-vision` `PoseLandmarker` runtime wrapper.
 */
export class PoseTracker {
  private readonly wasmBasePath: string;
  private readonly modelAssetPath: string;
  private readonly createLandmarkerFn?: () => Promise<PoseLandmarkerLike>;

  private landmarker: PoseLandmarkerLike | null = null;
  private initPromise: Promise<boolean> | null = null;
  private status: PoseTrackerStatus = 'uninitialized';
  private errorMessage: string | null = null;
  private lastVideoTimestampMs = -1;
  private generation = 0;

  constructor(options?: PoseTrackerOptions) {
    this.wasmBasePath = options?.wasmBasePath ?? DEFAULT_MEDIAPIPE_WASM_PATH;
    this.modelAssetPath = options?.modelAssetPath ?? DEFAULT_POSE_MODEL_PATH;
    this.createLandmarkerFn = options?.createLandmarker;
  }

  getStatus(): PoseTrackerStatus {
    return this.status;
  }

  getErrorMessage(): string | null {
    return this.errorMessage;
  }

  async init(): Promise<boolean> {
    if (this.status === 'ready' && this.landmarker) {
      return true;
    }
    if (this.initPromise) {
      return this.initPromise;
    }

    const myGen = this.generation;
    this.status = 'loading';
    this.errorMessage = null;

    this.initPromise = (async () => {
      try {
        const instance = this.createLandmarkerFn
          ? await this.createLandmarkerFn()
          : await defaultCreateLandmarker(
              this.wasmBasePath,
              this.modelAssetPath,
            );
        if (myGen !== this.generation) {
          instance.close();
          return false;
        }
        this.landmarker = instance;
        this.status = 'ready';
        return true;
      } catch {
        if (myGen === this.generation) {
          this.status = 'error';
          this.errorMessage =
            'Could not load on-device pose tracking model. Switch to Demo Mode to train offline.';
        }
        return false;
      } finally {
        if (myGen === this.generation) {
          this.initPromise = null;
        }
      }
    })();

    return this.initPromise;
  }

  detectVideoFrame(
    video: HTMLVideoElement | null,
    timestampMs: number,
  ): PoseFrame | null {
    if (
      this.status !== 'ready' ||
      !this.landmarker ||
      !video ||
      video.readyState < 2 ||
      video.videoWidth <= 0 ||
      video.videoHeight <= 0 ||
      !Number.isFinite(timestampMs) ||
      timestampMs < 0 ||
      timestampMs <= this.lastVideoTimestampMs
    ) {
      return null;
    }

    this.lastVideoTimestampMs = timestampMs;

    try {
      const result = this.landmarker.detectForVideo(video, timestampMs);
      const firstPose = result.landmarks?.[0];
      if (!firstPose || firstPose.length === 0) {
        return null;
      }
      return {
        timestampMs,
        landmarks: firstPose.map((lm) => ({
          x: lm.x,
          y: lm.y,
          z: lm.z,
          visibility: lm.visibility,
        })),
      };
    } catch {
      return null;
    }
  }

  dispose(): void {
    this.generation += 1;
    this.status = 'uninitialized';
    this.errorMessage = null;
    this.initPromise = null;
    this.lastVideoTimestampMs = -1;
    if (this.landmarker) {
      try {
        this.landmarker.close();
      } catch {
        // Ignore close failure
      }
      this.landmarker = null;
    }
  }
}
