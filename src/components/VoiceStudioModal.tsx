import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
} from 'react';
import type { VoiceProfileSummary } from '../core/types';
import {
  BOXING_VOICE_SCRIPT,
  createVoiceProfile,
  prewarmVoiceProfileApi,
} from '../runtime/voiceApi';
import {
  MAX_RECORDING_SECONDS,
  MAX_VOICE_UPLOAD_BYTES,
  VoiceSampleRecorder,
  blobToBase64,
} from '../runtime/voiceRecorder';

export interface VoiceStudioModalProps {
  voiceCloningConfigured: boolean;
  accessPin: string | null;
  recorderFactory?: (callbacks: {
    onTick: (elapsedSeconds: number) => void;
    onAutoStop: (result: {
      blob: Blob;
      mimeType: string;
      durationSeconds: number;
      previewUrl: string | null;
    } | null) => void;
  }) => VoiceSampleRecorder;
  onUnauthorized: () => void;
  onClose: () => void;
  onSaved: (profile: VoiceProfileSummary, statusMessage: string) => void;
}

const ACCEPTED_MIME_TYPES = new Set([
  'audio/webm',
  'audio/wav',
  'audio/x-wav',
  'audio/mpeg',
  'audio/mp4',
  'audio/x-m4a',
  'audio/ogg',
]);

const EXT_TO_MIME: Readonly<Record<string, string>> = Object.freeze({
  webm: 'audio/webm',
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
});

function formatTimer(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function inferUploadMimeType(file: File): string | null {
  const rawBase = (file.type || '').split(';', 1)[0].trim().toLowerCase();
  if (ACCEPTED_MIME_TYPES.has(rawBase)) {
    return rawBase;
  }
  const dotIdx = file.name.lastIndexOf('.');
  if (dotIdx >= 0) {
    const ext = file.name.slice(dotIdx + 1).toLowerCase();
    if (Object.prototype.hasOwnProperty.call(EXT_TO_MIME, ext)) {
      return EXT_TO_MIME[ext];
    }
  }
  return null;
}

function formatSizeMb(bytes: number): string {
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function VoiceStudioModal({
  voiceCloningConfigured,
  accessPin,
  recorderFactory,
  onUnauthorized,
  onClose,
  onSaved,
}: VoiceStudioModalProps) {
  const [name, setName] = useState('');
  const [consent, setConsent] = useState(false);
  const [recording, setRecording] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [sampleBlob, setSampleBlob] = useState<Blob | null>(null);
  const [sampleMimeType, setSampleMimeType] = useState<string>('audio/webm');
  const [sampleDurationSeconds, setSampleDurationSeconds] = useState<
    number | undefined
  >(undefined);
  const [sampleSourceLabel, setSampleSourceLabel] = useState<string | null>(
    null,
  );
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savingStep, setSavingStep] = useState<string | null>(null);

  const recorderRef = useRef<VoiceSampleRecorder | null>(null);
  const uploadObjectUrlRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const savingRef = useRef(false);

  const revokeUploadPreview = useCallback(() => {
    if (
      uploadObjectUrlRef.current &&
      typeof URL !== 'undefined' &&
      typeof URL.revokeObjectURL === 'function'
    ) {
      URL.revokeObjectURL(uploadObjectUrlRef.current);
      uploadObjectUrlRef.current = null;
    }
  }, []);

  const getRecorder = useCallback((): VoiceSampleRecorder => {
    if (!recorderRef.current) {
      const callbacks = {
        onTick: (seconds: number) => {
          if (mountedRef.current) {
            setElapsedSeconds(seconds);
          }
        },
        onAutoStop: (
          result: {
            blob: Blob;
            mimeType: string;
            durationSeconds: number;
            previewUrl: string | null;
          } | null,
        ) => {
          if (!mountedRef.current) {
            return;
          }
          setRecording(false);
          if (result) {
            revokeUploadPreview();
            setSampleBlob(result.blob);
            setSampleMimeType(result.mimeType);
            setSampleDurationSeconds(result.durationSeconds);
            setPreviewUrl(result.previewUrl);
            setSampleSourceLabel(
              `Recorded ${result.durationSeconds}s (${formatSizeMb(result.blob.size)})`,
            );
          }
        },
      };
      recorderRef.current = recorderFactory
        ? recorderFactory(callbacks)
        : new VoiceSampleRecorder(callbacks);
    }
    return recorderRef.current;
  }, [recorderFactory, revokeUploadPreview]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      recorderRef.current?.dispose();
      recorderRef.current = null;
      revokeUploadPreview();
    };
  }, [revokeUploadPreview]);

  const handleToggleRecording = async () => {
    if (savingRef.current || saving) {
      return;
    }
    const recorder = getRecorder();
    setError(null);

    if (recording) {
      const result = await recorder.stop();
      if (!mountedRef.current) {
        return;
      }
      setRecording(false);
      if (result) {
        revokeUploadPreview();
        setSampleBlob(result.blob);
        setSampleMimeType(result.mimeType);
        setSampleDurationSeconds(result.durationSeconds);
        setPreviewUrl(result.previewUrl);
        setSampleSourceLabel(
          `Recorded ${result.durationSeconds}s (${formatSizeMb(result.blob.size)})`,
        );
      } else {
        setError('No audio captured. Please try recording again or upload a file.');
      }
      return;
    }

    revokeUploadPreview();
    setSampleBlob(null);
    setSampleDurationSeconds(undefined);
    setSampleSourceLabel(null);
    setPreviewUrl(null);
    setElapsedSeconds(0);

    const startRes = await recorder.start();
    if (!mountedRef.current) {
      recorder.cancel();
      return;
    }
    if (!startRes.ok) {
      setError(
        startRes.errorMessage ??
          'Unable to start microphone recording. Upload an audio file instead.',
      );
      return;
    }
    setRecording(true);
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) {
      return;
    }
    setError(null);

    // Always cancel to abort any pending getUserMedia request as well as active recording / preview URL
    recorderRef.current?.cancel();
    setRecording(false);
    setElapsedSeconds(0);

    const mime = inferUploadMimeType(file);
    if (!mime) {
      setError(
        'Unsupported audio format. Please use .webm, .wav, .mp3, .m4a, or .ogg.',
      );
      return;
    }
    if (file.size > MAX_VOICE_UPLOAD_BYTES) {
      setError('Audio file exceeds the 10 MB limit.');
      return;
    }
    if (file.size < 1024) {
      setError('Audio file is too small (minimum 1 KB).');
      return;
    }

    revokeUploadPreview();
    let nextPreview: string | null = null;
    if (
      typeof URL !== 'undefined' &&
      typeof URL.createObjectURL === 'function'
    ) {
      nextPreview = URL.createObjectURL(file);
      uploadObjectUrlRef.current = nextPreview;
    }

    setSampleBlob(file);
    setSampleMimeType(mime);
    setSampleDurationSeconds(undefined);
    setPreviewUrl(nextPreview);
    setSampleSourceLabel(`Uploaded ${file.name} (${formatSizeMb(file.size)})`);
  };

  const handleSave = async () => {
    if (savingRef.current) {
      return;
    }
    setError(null);
    const trimmedName = name.trim();
    if (trimmedName.length < 1 || trimmedName.length > 40) {
      setError('Enter a coach name between 1 and 40 characters.');
      return;
    }
    if (!consent) {
      setError('Please confirm permission to record and clone this voice.');
      return;
    }
    if (!sampleBlob) {
      setError('Record a voice sample or upload an audio file first.');
      return;
    }
    if (sampleBlob.size < 1024) {
      setError('Voice sample is too short (minimum 1 KB).');
      return;
    }
    if (sampleBlob.size > MAX_VOICE_UPLOAD_BYTES) {
      setError('Voice sample exceeds the 10 MB limit.');
      return;
    }

    savingRef.current = true;
    setSaving(true);
    setSavingStep('Saving voice profile…');

    try {
      const audioBase64 = await blobToBase64(sampleBlob);
      if (!mountedRef.current) {
        return;
      }
      const createRes = await createVoiceProfile(
        {
          name: trimmedName,
          consent: true,
          mimeType: sampleMimeType,
          audioBase64,
          durationSeconds: sampleDurationSeconds,
        },
        accessPin,
      );
      if (!mountedRef.current) {
        return;
      }

      if (!createRes.ok) {
        if (createRes.status === 401) {
          onUnauthorized();
          onClose();
          return;
        }
        setError(createRes.error);
        return;
      }

      let savedProfile = createRes.voice;
      let statusMessage = `Saved "${savedProfile.name}".`;

      if (voiceCloningConfigured) {
        setSavingStep('Pre-warming live coaching cues…');
        const prewarmRes = await prewarmVoiceProfileApi(
          savedProfile.id,
          accessPin,
        );
        if (!mountedRef.current) {
          return;
        }
        if (prewarmRes.ok) {
          savedProfile = {
            ...savedProfile,
            prewarmedCount: prewarmRes.synthesized + prewarmRes.cached,
          };
          statusMessage = `Saved "${savedProfile.name}" and pre-warmed ${savedProfile.prewarmedCount}/${prewarmRes.total} cues.`;
        } else if (prewarmRes.status === 401) {
          onUnauthorized();
          onClose();
          return;
        } else {
          statusMessage = `Saved "${savedProfile.name}". Pre-warm skipped: ${prewarmRes.error}`;
        }
      } else {
        statusMessage = `Saved "${savedProfile.name}". Configure LOCAL_VOICE_CLONE_URL in .env to synthesize & pre-warm cues.`;
      }

      onSaved(savedProfile, statusMessage);
    } catch {
      if (mountedRef.current) {
        setError('Unable to encode or upload the voice sample.');
      }
    } finally {
      savingRef.current = false;
      if (mountedRef.current) {
        setSaving(false);
        setSavingStep(null);
      }
    }
  };

  const handleClose = () => {
    if (savingRef.current || saving) {
      return;
    }
    recorderRef.current?.dispose();
    recorderRef.current = null;
    revokeUploadPreview();
    onClose();
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="voice-studio-title"
    >
      <div className="modal-sheet studio-sheet">
        <div className="modal-header">
          <div>
            <p className="modal-eyebrow">Voice Studio</p>
            <h2 id="voice-studio-title" className="modal-title">
              Record or Add Coach Voice
            </h2>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            disabled={saving}
            onClick={handleClose}
          >
            Close
          </button>
        </div>

        <label className="setting-row setting-row-stack">
          <span className="setting-label">Voice Name (1–40 characters)</span>
          <input
            type="text"
            className="text-input"
            maxLength={40}
            placeholder="e.g., Coach Marcus"
            value={name}
            disabled={saving}
            onChange={(event) => setName(event.target.value)}
          />
        </label>

        <div className="studio-script-card">
          <div className="studio-script-label">
            High-Energy 20s Boxing Script
          </div>
          <p className="studio-script-text">{BOXING_VOICE_SCRIPT}</p>
        </div>

        <div className="studio-recorder-controls">
          <button
            type="button"
            className={`btn btn-ergonomic btn-full ${recording ? 'btn-danger' : 'btn-primary'}`}
            disabled={saving}
            onClick={() => void handleToggleRecording()}
          >
            {recording ? 'Stop Recording' : 'Record Sample'}
          </button>
          <div
            className="studio-timer tabular"
            aria-label="Recording timer"
            role="status"
          >
            {formatTimer(elapsedSeconds)} / {formatTimer(MAX_RECORDING_SECONDS)}
          </div>
        </div>

        <div className="studio-upload-row">
          <label className="btn btn-secondary btn-compact file-upload-label">
            Or Upload Audio File
            <input
              type="file"
              accept=".webm,.wav,.mp3,.m4a,.ogg,audio/*"
              className="sr-only"
              disabled={saving}
              onChange={handleFileChange}
            />
          </label>
          <span className="setting-help">.webm, .wav, .mp3, .m4a, .ogg (≤ 10 MB)</span>
        </div>

        {sampleSourceLabel && (
          <div className="studio-preview-card">
            <div className="studio-preview-label">{sampleSourceLabel}</div>
            {previewUrl ? (
              <audio
                controls
                preload="metadata"
                src={previewUrl}
                aria-label="Listen back preview"
                className="studio-audio-player"
              />
            ) : (
              <p className="setting-help">Sample captured and ready to save.</p>
            )}
          </div>
        )}

        <label className="studio-consent-row">
          <input
            type="checkbox"
            checked={consent}
            disabled={saving}
            onChange={(event) => setConsent(event.target.checked)}
          />
          <span>
            I have permission to record and clone this voice for personal boxing
            coaching.
          </span>
        </label>

        {error && (
          <p className="input-hint-error" role="alert">
            {error}
          </p>
        )}

        {savingStep && (
          <p className="setting-help" role="status">
            {savingStep}
          </p>
        )}

        <div className="modal-actions">
          <button
            type="button"
            className="btn btn-primary btn-ergonomic btn-full"
            disabled={saving || recording}
            onClick={() => void handleSave()}
          >
            {saving
              ? savingStep ?? 'Saving…'
              : voiceCloningConfigured
                ? 'Save & Pre-Warm'
                : 'Save Voice Profile'}
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-ergonomic btn-full"
            disabled={saving}
            onClick={handleClose}
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
