export interface MediaRecorderLike {
  readonly state: RecordingState | string;
  readonly mimeType?: string;
  ondataavailable: ((event: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  onerror: ((event: unknown) => void) | null;
  start(timeslice?: number): void;
  stop(): void;
}

export interface UrlApiLike {
  createObjectURL(blob: Blob): string;
  revokeObjectURL(url: string): void;
}

export interface RoundRecorderOptions {
  createRecorder?: (
    stream: MediaStream,
    mimeType?: string,
  ) => MediaRecorderLike;
  isTypeSupported?: (mimeType: string) => boolean;
  urlApi?: UrlApiLike;
  stopTimeoutMs?: number;
}

export const DEFAULT_RECORDER_STOP_TIMEOUT_MS = 3000;

const PREFERRED_MIME_TYPES = [
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
  'video/mp4',
] as const;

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

/**
 * Optional local round video recorder wrapping `MediaRecorder` with MIME fallback,
 * bounded stop timeout, and guaranteed ObjectURL cleanup on stop/revoke/dispose.
 */
export class RoundRecorder {
  private readonly createRecorderFn: (
    stream: MediaStream,
    mimeType?: string,
  ) => MediaRecorderLike;
  private readonly isTypeSupportedFn: (mimeType: string) => boolean;
  private readonly urlApi: UrlApiLike | null;
  private readonly stopTimeoutMs: number;

  private recorder: MediaRecorderLike | null = null;
  private chunks: Blob[] = [];
  private activeMimeType = 'video/webm';
  private objectUrl: string | null = null;
  private stopPromise: Promise<string | null> | null = null;
  private stopFinishFn: ((emitBlob: boolean) => void) | null = null;
  private stopEpoch = 0;
  private disposed = false;

  constructor(options?: RoundRecorderOptions) {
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
        : DEFAULT_RECORDER_STOP_TIMEOUT_MS;
  }

  isSupported(): boolean {
    if (this.disposed || !this.urlApi) {
      return false;
    }
    if (this.createRecorderFn !== defaultCreateRecorder) {
      return true;
    }
    return (
      typeof window !== 'undefined' && typeof window.MediaRecorder === 'function'
    );
  }

  isRecording(): boolean {
    return this.recorder !== null && this.recorder.state === 'recording';
  }

  getObjectUrl(): string | null {
    return this.objectUrl;
  }

  private selectMimeType(): string | undefined {
    for (const candidate of PREFERRED_MIME_TYPES) {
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

  start(stream: MediaStream | null): boolean {
    if (this.disposed || !stream || !this.isSupported()) {
      return false;
    }
    if (this.isRecording()) {
      return true;
    }

    this.revoke();
    this.chunks = [];

    try {
      const mimeType = this.selectMimeType();
      const instance = this.createRecorderFn(stream, mimeType);
      this.activeMimeType = mimeType ?? instance.mimeType ?? 'video/webm';
      instance.ondataavailable = (event) => {
        if (event?.data && event.data.size > 0) {
          this.chunks.push(event.data);
        }
      };
      this.recorder = instance;
      instance.start(250);
      return true;
    } catch {
      this.recorder = null;
      this.chunks = [];
      return false;
    }
  }

  async stop(): Promise<string | null> {
    if (this.stopPromise) {
      return this.stopPromise;
    }
    const current = this.recorder;
    if (!current || current.state === 'inactive') {
      this.recorder = null;
      return this.objectUrl;
    }

    const myStopEpoch = ++this.stopEpoch;

    this.stopPromise = new Promise<string | null>((resolve) => {
      let settled = false;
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

        if (
          !emitBlob ||
          this.disposed ||
          myStopEpoch !== this.stopEpoch ||
          !this.urlApi ||
          this.chunks.length === 0
        ) {
          this.chunks = [];
          resolve(null);
          return;
        }

        try {
          const blob = new Blob(this.chunks, { type: this.activeMimeType });
          this.chunks = [];
          this.revokeCurrentUrl();
          this.objectUrl = this.urlApi.createObjectURL(blob);
          resolve(this.objectUrl);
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

    return this.stopPromise;
  }

  private revokeCurrentUrl(): void {
    if (this.objectUrl && this.urlApi) {
      const urlToRevoke = this.objectUrl;
      this.objectUrl = null;
      try {
        this.urlApi.revokeObjectURL(urlToRevoke);
      } catch {
        // Ignore revoke errors
      }
    } else {
      this.objectUrl = null;
    }
  }

  revoke(): void {
    this.stopEpoch += 1;
    if (this.stopFinishFn) {
      this.stopFinishFn(false);
    }
    this.revokeCurrentUrl();
  }

  dispose(): void {
    this.disposed = true;
    this.stopEpoch += 1;
    const current = this.recorder;
    if (this.stopFinishFn) {
      this.stopFinishFn(false);
    }
    if (current && current.state !== 'inactive') {
      current.ondataavailable = null;
      current.onstop = null;
      current.onerror = null;
      try {
        current.stop();
      } catch {
        // Ignore stop errors during teardown
      }
    }
    this.recorder = null;
    this.chunks = [];
    this.revokeCurrentUrl();
  }
}
