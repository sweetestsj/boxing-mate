import type { MediaRecorderLike, UrlApiLike } from './recorder';

export const MAX_RECORDING_SECONDS = 45;
export const MAX_VOICE_UPLOAD_BYTES = 10 * 1024 * 1024;
export const VOICE_RECORDER_STOP_TIMEOUT_MS = 3000;

export const PREFERRED_AUDIO_MIME_TYPES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg',
] as const;

export interface VoiceRecordingResult {
  blob: Blob;
  mimeType: string;
  durationSeconds: number;
  previewUrl: string | null;
}

export interface VoiceSampleStartResult {
  ok: boolean;
  errorMessage?: string;
}

export interface VoiceSampleRecorderOptions {
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  createRecorder?: (
    stream: MediaStream,
    mimeType?: string,
  ) => MediaRecorderLike;
  isTypeSupported?: (mimeType: string) => boolean;
  urlApi?: UrlApiLike | null;
  stopTimeoutMs?: number;
  maxDurationSeconds?: number;
  nowMs?: () => number;
  onTick?: (elapsedSeconds: number) => void;
  onAutoStop?: (result: VoiceRecordingResult | null) => void;
}

function defaultGetUserMedia(
  constraints: MediaStreamConstraints,
): Promise<MediaStream> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getUserMedia !== 'function'
  ) {
    return Promise.reject(
      new Error('Microphone recording is not supported in this browser.'),
    );
  }
  return navigator.mediaDevices.getUserMedia(constraints);
}

function defaultIsTypeSupported(mimeType: string): boolean {
  if (
    typeof window === 'undefined' ||
    typeof window.MediaRecorder === 'undefined' ||
    typeof window.MediaRecorder.isTypeSupported !== 'function'
  ) {
    return false;
  }
  return window.MediaRecorder.isTypeSupported(mimeType);
}

function defaultCreateRecorder(
  stream: MediaStream,
  mimeType?: string,
): MediaRecorderLike {
  const ctor = window.MediaRecorder;
  return (
    mimeType ? new ctor(stream, { mimeType }) : new ctor(stream)
  ) as unknown as MediaRecorderLike;
}

function defaultUrlApi(): UrlApiLike | null {
  if (
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function' ||
    typeof URL.revokeObjectURL !== 'function'
  ) {
    return null;
  }
  return URL;
}

function defaultNowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function stopStreamTracks(stream: MediaStream | null): void {
  if (!stream) {
    return;
  }
  try {
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        // Ignore individual track stop errors
      }
    }
  } catch {
    // Ignore getTracks errors
  }
}

function mapMicErrorMessage(err: unknown): string {
  const name =
    err && typeof err === 'object' && 'name' in err
      ? String((err as { name?: unknown }).name)
      : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Microphone permission denied. Allow mic access in your browser settings or upload an audio file instead.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No microphone detected on this device. Upload an audio file instead.';
  }
  if (err instanceof Error && err.message.trim() !== '') {
    return err.message;
  }
  return 'Could not access microphone. Upload an audio file instead.';
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  if (typeof btoa === 'function') {
    return btoa(binary);
  }
  const nodeBuffer = (
    globalThis as unknown as {
      Buffer?: { from(data: Uint8Array): { toString(enc: string): string } };
    }
  ).Buffer;
  if (nodeBuffer) {
    return nodeBuffer.from(bytes).toString('base64');
  }
  throw new Error('Base64 encoding is unavailable in this environment.');
}

/**
 * Encodes a `Blob` into raw base64 (without any `data:...;base64,` prefix).
 */
export async function blobToBase64(blob: Blob): Promise<string> {
  if (typeof blob.arrayBuffer === 'function') {
    const buffer = await blob.arrayBuffer();
    return bytesToBase64(new Uint8Array(buffer));
  }

  return new Promise<string>((resolve, reject) => {
    if (typeof FileReader === 'undefined') {
      reject(new Error('Unable to read audio blob in this environment.'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (result instanceof ArrayBuffer) {
        resolve(bytesToBase64(new Uint8Array(result)));
        return;
      }
      if (typeof result === 'string') {
        const commaIdx = result.indexOf(',');
        resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
        return;
      }
      reject(new Error('Unexpected FileReader result type.'));
    };
    reader.onerror = () => reject(new Error('Failed to read audio blob.'));
    reader.readAsArrayBuffer(blob);
  });
}

/**
 * Audio-only microphone recorder for Voice Studio with MIME fallback,
 * auto-stop at `MAX_RECORDING_SECONDS` (45s), bounded stop timeout (3000ms),
 * guaranteed `track.stop()` mic teardown, and guaranteed `URL.revokeObjectURL` cleanup.
 */
export class VoiceSampleRecorder {
  private readonly getUserMediaFn: (
    constraints: MediaStreamConstraints,
  ) => Promise<MediaStream>;
  private readonly createRecorderFn: (
    stream: MediaStream,
    mimeType?: string,
  ) => MediaRecorderLike;
  private readonly isTypeSupportedFn: (mimeType: string) => boolean;
  private readonly urlApi: UrlApiLike | null;
  private readonly stopTimeoutMs: number;
  private readonly maxDurationSeconds: number;
  private readonly nowMs: () => number;
  private readonly onTick?: (elapsedSeconds: number) => void;
  private readonly onAutoStop?: (result: VoiceRecordingResult | null) => void;

  private stream: MediaStream | null = null;
  private recorder: MediaRecorderLike | null = null;
  private chunks: Blob[] = [];
  private activeMimeType = 'audio/webm';
  private startedAtMs = 0;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private autoStopTimer: ReturnType<typeof setTimeout> | null = null;
  private previewUrl: string | null = null;
  private stopPromise: Promise<VoiceRecordingResult | null> | null = null;
  private stopFinishFn: ((emitBlob: boolean) => void) | null = null;
  private sessionEpoch = 0;
  private starting = false;
  private disposed = false;

  constructor(options?: VoiceSampleRecorderOptions) {
    this.getUserMediaFn = options?.getUserMedia ?? defaultGetUserMedia;
    this.createRecorderFn = options?.createRecorder ?? defaultCreateRecorder;
    this.isTypeSupportedFn =
      options?.isTypeSupported ?? defaultIsTypeSupported;
    this.urlApi =
      options?.urlApi !== undefined ? options.urlApi : defaultUrlApi();
    this.stopTimeoutMs =
      typeof options?.stopTimeoutMs === 'number' &&
      Number.isFinite(options.stopTimeoutMs) &&
      options.stopTimeoutMs > 0
        ? options.stopTimeoutMs
        : VOICE_RECORDER_STOP_TIMEOUT_MS;
    this.maxDurationSeconds =
      typeof options?.maxDurationSeconds === 'number' &&
      Number.isFinite(options.maxDurationSeconds) &&
      options.maxDurationSeconds > 0
        ? options.maxDurationSeconds
        : MAX_RECORDING_SECONDS;
    this.nowMs = options?.nowMs ?? defaultNowMs;
    this.onTick = options?.onTick;
    this.onAutoStop = options?.onAutoStop;
  }

  isSupported(): boolean {
    if (this.disposed) {
      return false;
    }
    const hasGetUserMedia =
      this.getUserMediaFn !== defaultGetUserMedia ||
      (typeof navigator !== 'undefined' &&
        Boolean(navigator.mediaDevices) &&
        typeof navigator.mediaDevices.getUserMedia === 'function');
    const hasMediaRecorder =
      this.createRecorderFn !== defaultCreateRecorder ||
      (typeof window !== 'undefined' &&
        typeof window.MediaRecorder === 'function');
    return hasGetUserMedia && hasMediaRecorder;
  }

  isRecording(): boolean {
    return this.recorder !== null && this.recorder.state === 'recording';
  }

  getPreviewUrl(): string | null {
    return this.previewUrl;
  }

  private selectMimeType(): string | undefined {
    for (const candidate of PREFERRED_AUDIO_MIME_TYPES) {
      try {
        if (this.isTypeSupportedFn(candidate)) {
          return candidate;
        }
      } catch {
        // Continue trying fallback MIME types
      }
    }
    return undefined;
  }

  private clearTimers(): void {
    if (this.tickTimer !== null) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    if (this.autoStopTimer !== null) {
      clearTimeout(this.autoStopTimer);
      this.autoStopTimer = null;
    }
  }

  private releaseStream(): void {
    const active = this.stream;
    this.stream = null;
    stopStreamTracks(active);
  }

  private revokePreviewUrl(): void {
    if (this.previewUrl && this.urlApi) {
      const toRevoke = this.previewUrl;
      this.previewUrl = null;
      try {
        this.urlApi.revokeObjectURL(toRevoke);
      } catch {
        // Ignore revoke errors
      }
    } else {
      this.previewUrl = null;
    }
  }

  async start(): Promise<VoiceSampleStartResult> {
    if (this.disposed) {
      return { ok: false, errorMessage: 'Recorder has been closed.' };
    }
    if (!this.isSupported()) {
      return {
        ok: false,
        errorMessage:
          'Microphone recording is not supported in this browser. Upload an audio file instead.',
      };
    }
    if (this.isRecording() || this.starting) {
      return { ok: true };
    }

    this.starting = true;
    const myEpoch = ++this.sessionEpoch;
    this.revokePreviewUrl();
    this.clearTimers();
    this.chunks = [];

    let acquiredStream: MediaStream;
    try {
      acquiredStream = await this.getUserMediaFn({ audio: true });
    } catch (err) {
      if (myEpoch === this.sessionEpoch) {
        this.starting = false;
      }
      return { ok: false, errorMessage: mapMicErrorMessage(err) };
    }

    if (this.disposed || myEpoch !== this.sessionEpoch) {
      if (myEpoch === this.sessionEpoch) {
        this.starting = false;
      }
      stopStreamTracks(acquiredStream);
      return { ok: false, errorMessage: 'Recording cancelled.' };
    }

    try {
      const mimeType = this.selectMimeType();
      const instance = this.createRecorderFn(acquiredStream, mimeType);
      this.activeMimeType = (
        mimeType ??
        instance.mimeType ??
        'audio/webm'
      )
        .split(';', 1)[0]
        .trim()
        .toLowerCase();

      instance.ondataavailable = (event) => {
        if (event?.data && event.data.size > 0) {
          this.chunks.push(event.data);
        }
      };

      this.stream = acquiredStream;
      this.recorder = instance;
      this.startedAtMs = this.nowMs();
      instance.start(250);
      this.starting = false;

      this.onTick?.(0);
      this.tickTimer = setInterval(() => {
        if (this.disposed || myEpoch !== this.sessionEpoch) {
          this.clearTimers();
          return;
        }
        const elapsed = Math.min(
          this.maxDurationSeconds,
          Math.max(0, (this.nowMs() - this.startedAtMs) / 1000),
        );
        this.onTick?.(elapsed);
      }, 250);

      this.autoStopTimer = setTimeout(() => {
        if (this.disposed || myEpoch !== this.sessionEpoch) {
          return;
        }
        void this.stop().then((result) => {
          if (!this.disposed && myEpoch === this.sessionEpoch) {
            this.onAutoStop?.(result);
          }
        });
      }, this.maxDurationSeconds * 1000);

      return { ok: true };
    } catch {
      if (myEpoch === this.sessionEpoch) {
        this.starting = false;
        this.recorder = null;
        this.chunks = [];
        this.clearTimers();
      }
      stopStreamTracks(acquiredStream);
      return {
        ok: false,
        errorMessage:
          'Unable to start microphone recording. Upload an audio file instead.',
      };
    }
  }

  async stop(): Promise<VoiceRecordingResult | null> {
    if (this.stopPromise) {
      return this.stopPromise;
    }

    this.clearTimers();
    const current = this.recorder;
    if (!current || current.state === 'inactive') {
      this.recorder = null;
      this.releaseStream();
      return null;
    }

    const myEpoch = this.sessionEpoch;
    const elapsedSeconds = Math.min(
      this.maxDurationSeconds,
      Math.max(1, Math.round((this.nowMs() - this.startedAtMs) / 1000)),
    );

    let settled = false;
    const pendingPromise = new Promise<VoiceRecordingResult | null>((resolve) => {
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

      const finish = (emitBlob: boolean) => {
        if (settled) {
          return;
        }
        settled = true;
        if (timeoutHandle !== undefined) {
          clearTimeout(timeoutHandle);
        }
        current.ondataavailable = null;
        current.onstop = null;
        current.onerror = null;
        if (this.recorder === current) {
          this.recorder = null;
        }
        this.stopPromise = null;
        if (this.stopFinishFn === finish) {
          this.stopFinishFn = null;
        }
        this.releaseStream();

        if (
          !emitBlob ||
          this.disposed ||
          myEpoch !== this.sessionEpoch ||
          this.chunks.length === 0
        ) {
          this.chunks = [];
          resolve(null);
          return;
        }

        try {
          const blob = new Blob(this.chunks, { type: this.activeMimeType });
          this.chunks = [];
          this.revokePreviewUrl();
          const previewUrl = this.urlApi
            ? this.urlApi.createObjectURL(blob)
            : null;
          this.previewUrl = previewUrl;
          resolve({
            blob,
            mimeType: this.activeMimeType,
            durationSeconds: elapsedSeconds,
            previewUrl,
          });
        } catch {
          this.chunks = [];
          resolve(null);
        }
      };

      this.stopFinishFn = finish;
      timeoutHandle = setTimeout(() => finish(false), this.stopTimeoutMs);
      current.onstop = () => finish(true);
      current.onerror = () => finish(false);

      try {
        current.stop();
      } catch {
        finish(false);
      }
    });

    if (!settled) {
      this.stopPromise = pendingPromise;
    }
    return pendingPromise;
  }

  cancel(): void {
    this.sessionEpoch += 1;
    this.starting = false;
    this.clearTimers();
    if (this.stopFinishFn) {
      this.stopFinishFn(false);
    } else if (this.recorder) {
      const current = this.recorder;
      this.recorder = null;
      current.ondataavailable = null;
      current.onstop = null;
      current.onerror = null;
      try {
        if (current.state !== 'inactive') {
          current.stop();
        }
      } catch {
        // Ignore stop errors on cancel
      }
    }
    this.chunks = [];
    this.releaseStream();
    this.revokePreviewUrl();
  }

  revoke(): void {
    this.revokePreviewUrl();
  }

  dispose(): void {
    this.disposed = true;
    this.cancel();
  }
}
