export interface WakeLockSentinelLike {
  readonly released?: boolean;
  release(): Promise<void> | void;
  addEventListener?(type: 'release', listener: () => void): void;
  removeEventListener?(type: 'release', listener: () => void): void;
}

export interface WakeLockApiLike {
  request(type: 'screen'): Promise<WakeLockSentinelLike>;
}

export interface WakeLockDocumentLike {
  readonly visibilityState: DocumentVisibilityState | string;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

export interface WakeLockManagerOptions {
  wakeLockApi?: WakeLockApiLike | null;
  documentRef?: WakeLockDocumentLike | null;
  onStateChange?: (active: boolean) => void;
}

function defaultWakeLockApi(): WakeLockApiLike | null {
  if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) {
    return null;
  }
  return (navigator.wakeLock as unknown as WakeLockApiLike) ?? null;
}

function defaultDocumentRef(): WakeLockDocumentLike | null {
  if (typeof document === 'undefined') {
    return null;
  }
  return document as unknown as WakeLockDocumentLike;
}

/**
 * Screen Wake Lock API manager with automatic re-acquisition on `visibilitychange`
 * and full listener/sentinel cleanup on release/dispose.
 */
export class WakeLockManager {
  private readonly wakeLockApi: WakeLockApiLike | null;
  private readonly documentRef: WakeLockDocumentLike | null;
  private readonly onStateChange?: (active: boolean) => void;

  private desiredActive = false;
  private disposed = false;
  private sentinel: WakeLockSentinelLike | null = null;
  private listenerAttached = false;
  private requestEpoch = 0;

  constructor(options?: WakeLockManagerOptions) {
    this.wakeLockApi =
      options?.wakeLockApi !== undefined
        ? options.wakeLockApi
        : defaultWakeLockApi();
    this.documentRef =
      options?.documentRef !== undefined
        ? options.documentRef
        : defaultDocumentRef();
    this.onStateChange = options?.onStateChange;
  }

  isSupported(): boolean {
    return Boolean(this.wakeLockApi) && typeof this.wakeLockApi?.request === 'function';
  }

  isActive(): boolean {
    return this.sentinel !== null && this.sentinel.released !== true;
  }

  private readonly handleSentinelRelease = (): void => {
    this.detachSentinelListeners();
    this.sentinel = null;
    this.onStateChange?.(false);
  };

  private readonly handleVisibilityChange = (): void => {
    if (
      !this.disposed &&
      this.desiredActive &&
      this.documentRef?.visibilityState === 'visible' &&
      !this.isActive()
    ) {
      void this.requestLock();
    }
  };

  private detachSentinelListeners(): void {
    this.sentinel?.removeEventListener?.('release', this.handleSentinelRelease);
  }

  private async requestLock(): Promise<boolean> {
    if (!this.wakeLockApi || this.disposed || !this.desiredActive) {
      return false;
    }

    const myEpoch = ++this.requestEpoch;

    try {
      const acquired = await this.wakeLockApi.request('screen');
      if (this.disposed || !this.desiredActive || myEpoch !== this.requestEpoch) {
        try {
          await acquired.release();
        } catch {
          // Ignore release failure during stale/teardown cleanup
        }
        return false;
      }

      const previous = this.sentinel;
      if (previous && previous !== acquired) {
        this.detachSentinelListeners();
        try {
          await previous.release();
        } catch {
          // Ignore previous release failure
        }
      }

      this.sentinel = acquired;
      this.sentinel.addEventListener?.('release', this.handleSentinelRelease);
      this.onStateChange?.(true);
      return true;
    } catch {
      if (myEpoch === this.requestEpoch) {
        this.onStateChange?.(false);
      }
      return false;
    }
  }

  async acquire(): Promise<boolean> {
    if (this.disposed) {
      return false;
    }
    this.desiredActive = true;
    if (this.documentRef && !this.listenerAttached) {
      this.documentRef.addEventListener(
        'visibilitychange',
        this.handleVisibilityChange,
      );
      this.listenerAttached = true;
    }
    if (this.isActive()) {
      return true;
    }
    return this.requestLock();
  }

  async release(): Promise<void> {
    this.desiredActive = false;
    this.requestEpoch += 1;
    if (this.documentRef && this.listenerAttached) {
      this.documentRef.removeEventListener(
        'visibilitychange',
        this.handleVisibilityChange,
      );
      this.listenerAttached = false;
    }

    const current = this.sentinel;
    if (current) {
      this.detachSentinelListeners();
      this.sentinel = null;
      try {
        await current.release();
      } catch {
        // Ignore already-released sentinel errors
      }
    }
    this.onStateChange?.(false);
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await this.release();
  }
}
