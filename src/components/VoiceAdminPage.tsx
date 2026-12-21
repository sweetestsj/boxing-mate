import { useRef, useState, type FormEvent } from 'react';
import type { VoiceProfileSummary } from '../core/types';
import { getPrewarmTargetCount } from '../runtime/voiceApi';

export interface VoiceAdminPageProps {
  voices: VoiceProfileSummary[];
  voicesLoading: boolean;
  voicesError: string | null;
  activeProfileId: string | null;
  voiceCloningConfigured: boolean;
  serverOnline: boolean;
  pinRequired: boolean;
  pinUnlocked: boolean;
  pinBusy: boolean;
  pinError: string | null;
  prewarmingId: string | null;
  deletingId: string | null;
  statusMessage: string | null;
  onBack: () => void;
  onUnlockPin: (pin: string) => Promise<boolean>;
  onLockPin: () => void;
  onRefreshVoices: () => void;
  onUseVoice: (profileId: string) => void;
  onTestVoice: (profileId: string) => void;
  onPrewarmVoice: (profileId: string) => Promise<void>;
  onDeleteVoice: (profileId: string) => Promise<void>;
  onOpenStudio: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) {
    return iso;
  }
  try {
    return new Date(ms).toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return iso.slice(0, 10);
  }
}

export function VoiceAdminPage({
  voices,
  voicesLoading,
  voicesError,
  activeProfileId,
  voiceCloningConfigured,
  serverOnline,
  pinRequired,
  pinUnlocked,
  pinBusy,
  pinError,
  prewarmingId,
  deletingId,
  statusMessage,
  onBack,
  onUnlockPin,
  onLockPin,
  onRefreshVoices,
  onUseVoice,
  onTestVoice,
  onPrewarmVoice,
  onDeleteVoice,
  onOpenStudio,
}: VoiceAdminPageProps) {
  const [pinInput, setPinInput] = useState('');
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const busyActionRef = useRef(false);
  const prewarmTarget = getPrewarmTargetCount();
  const isLocked = pinRequired && !pinUnlocked;

  const handlePinSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const ok = await onUnlockPin(pinInput);
    if (ok) {
      setPinInput('');
    }
  };

  const handlePrewarm = async (profileId: string) => {
    if (busyActionRef.current) {
      return;
    }
    busyActionRef.current = true;
    try {
      await onPrewarmVoice(profileId);
    } finally {
      busyActionRef.current = false;
    }
  };

  const handleConfirmDelete = async (profileId: string) => {
    if (busyActionRef.current) {
      return;
    }
    busyActionRef.current = true;
    try {
      await onDeleteVoice(profileId);
      setConfirmRemoveId(null);
    } finally {
      busyActionRef.current = false;
    }
  };

  return (
    <main className="app-shell admin-shell">
      <header className="admin-header">
        <button
          type="button"
          className="btn btn-secondary btn-compact"
          onClick={onBack}
        >
          ← Back to Coach
        </button>
        <h1 className="app-title">Voice Admin</h1>
        <button
          type="button"
          className="btn btn-primary btn-compact"
          disabled={isLocked}
          onClick={onOpenStudio}
        >
          + Record / Add Voice
        </button>
      </header>

      <section
        className={`voice-status-card ${voiceCloningConfigured ? 'voice-status-card-hd' : 'voice-status-card-custom'}`}
        role="status"
        aria-label="Local voice cloning status"
      >
        <div className="voice-status-title">
          {voiceCloningConfigured
            ? 'Local Voice Cloning: Ready'
            : 'Local Voice Cloning: Not configured'}
        </div>
        <p className="voice-status-detail">
          {!serverOnline
            ? 'Server unreachable — saved profiles and cloning require the Boxing Mate Node backend.'
            : voiceCloningConfigured
              ? 'Custom voices synthesize locally on your Mac mini and cache live cues on disk for instant playback.'
              : 'Not configured — set LOCAL_VOICE_CLONE_URL in .env to enable cloning and cue pre-warming.'}
        </p>
      </section>

      {pinRequired && (
        <section className="controls-panel admin-pin-panel" aria-label="PIN access">
          {isLocked ? (
            <form className="pin-unlock-form" onSubmit={(e) => void handlePinSubmit(e)}>
              <div className="voice-status-title">Funnel PIN Required</div>
              <p className="setting-help">
                Enter your BOXING_MATE_PIN to manage saved voices and access server TTS/AI features.
              </p>
              <div className="pin-unlock-row">
                <input
                  type="password"
                  className="text-input pin-input"
                  aria-label="Access PIN"
                  placeholder="Enter PIN"
                  value={pinInput}
                  disabled={pinBusy}
                  onChange={(event) => setPinInput(event.target.value)}
                />
                <button
                  type="submit"
                  className="btn btn-primary btn-compact"
                  disabled={pinBusy || pinInput.trim() === ''}
                >
                  {pinBusy ? 'Checking…' : 'Unlock'}
                </button>
              </div>
              {pinError && (
                <p className="input-hint-error" role="alert">
                  {pinError}
                </p>
              )}
            </form>
          ) : (
            <div className="setting-row">
              <span className="setting-label">Access PIN Unlocked</span>
              <button
                type="button"
                className="btn btn-secondary btn-compact"
                onClick={onLockPin}
              >
                Lock
              </button>
            </div>
          )}
        </section>
      )}

      {statusMessage && (
        <div className="admin-feedback-banner" role="status">
          {statusMessage}
        </div>
      )}

      {!isLocked && (
        <section className="controls-panel" aria-label="Saved voice profiles">
          <div className="setting-row">
            <h2 className="admin-section-title">
              Saved Voice Profiles ({voices.length})
            </h2>
            <button
              type="button"
              className="btn btn-secondary btn-compact"
              disabled={voicesLoading}
              onClick={onRefreshVoices}
            >
              {voicesLoading ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>

          {voicesError && (
            <p className="input-hint-error" role="alert">
              {voicesError}
            </p>
          )}

          {voices.length === 0 ? (
            <div className="admin-empty-state">
              <p className="setting-help">
                No custom voice profiles yet. Record a short 20-second boxing script
                or upload an audio sample to coach in your own voice.
              </p>
              <button
                type="button"
                className="btn btn-primary btn-compact"
                onClick={onOpenStudio}
              >
                + Record / Add Voice
              </button>
            </div>
          ) : (
            <ul className="admin-voice-list">
              {voices.map((profile) => {
                const isActive = activeProfileId === profile.id;
                const isPrewarming = prewarmingId === profile.id;
                const isDeleting = deletingId === profile.id;
                const isConfirming = confirmRemoveId === profile.id;
                const durationPart =
                  profile.sampleDurationSeconds !== undefined
                    ? `${Math.round(profile.sampleDurationSeconds)}s · `
                    : '';

                return (
                  <li key={profile.id} className="admin-voice-card">
                    <div className="admin-voice-card-header">
                      <div>
                        <div className="admin-voice-name">{profile.name}</div>
                        <div className="admin-voice-meta tabular">
                          {formatDate(profile.createdAt)} · {durationPart}
                          {formatBytes(profile.sampleSizeBytes)} · Pre-warmed{' '}
                          {profile.prewarmedCount} / {prewarmTarget}
                        </div>
                      </div>
                      {isActive && (
                        <span className="phase-pill phase-pill-active">
                          Active
                        </span>
                      )}
                    </div>

                    <div className="admin-voice-actions">
                      {!isActive && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-compact"
                          onClick={() => onUseVoice(profile.id)}
                        >
                          Use Voice
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-secondary btn-compact"
                        onClick={() => onTestVoice(profile.id)}
                      >
                        Test
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-compact"
                        disabled={isPrewarming || prewarmingId !== null}
                        onClick={() => void handlePrewarm(profile.id)}
                      >
                        {isPrewarming ? 'Pre-Warming…' : 'Pre-Warm'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger btn-compact"
                        disabled={isDeleting}
                        onClick={() =>
                          setConfirmRemoveId(isConfirming ? null : profile.id)
                        }
                      >
                        Remove
                      </button>
                    </div>

                    {isConfirming && (
                      <div className="admin-confirm-box" role="alert">
                        <p className="admin-confirm-text">
                          Remove {profile.name}? This permanently deletes their
                          voice sample and cached audio clips.
                        </p>
                        <div className="admin-confirm-actions">
                          <button
                            type="button"
                            className="btn btn-danger btn-compact"
                            disabled={isDeleting}
                            onClick={() => void handleConfirmDelete(profile.id)}
                          >
                            {isDeleting ? 'Removing…' : 'Confirm Remove'}
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary btn-compact"
                            disabled={isDeleting}
                            onClick={() => setConfirmRemoveId(null)}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
    </main>
  );
}
