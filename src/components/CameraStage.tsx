import type { ChangeEvent, RefObject } from 'react';
import type { FootworkLiveState, RoundPhase } from '../core/types';

export type SourceMode = 'camera' | 'demo' | 'replay';

export interface CameraStageProps {
  sourceMode: SourceMode;
  onSourceModeChange: (mode: SourceMode) => void;
  videoRef: RefObject<HTMLVideoElement | null>;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  phase: RoundPhase;
  clockText: string;
  countdownSeconds: number;
  leftPunches: number;
  rightPunches: number;
  totalPunches: number;
  guardAlert: boolean;
  footworkState?: FootworkLiveState;
  activeCueText: string | null;
  isRecording: boolean;
  wakeLockActive: boolean;
  cameraError: string | null;
  poseStatusMessage: string | null;
  replayFileName: string | null;
  replayVideoUrl: string | null;
  onSelectReplayFile: (file: File) => void;
  onSwitchToDemo: () => void;
}

const PHASE_LABELS: Record<RoundPhase, string> = {
  idle: 'READY',
  countdown: 'COUNTDOWN',
  active: 'ACTIVE',
  paused: 'PAUSED',
  ended: 'ROUND OVER',
};

const FOOTWORK_LABELS: Record<FootworkLiveState, string> = {
  balanced: 'BASE OK',
  crossed: 'FEET CROSSED',
  flat: 'MOVE FEET',
  untracked: 'FEET OUT OF FRAME',
};

const FOOTWORK_PILL_CLASSES: Record<FootworkLiveState, string> = {
  balanced: 'footwork-pill-ok',
  crossed: 'footwork-pill-alert',
  flat: 'footwork-pill-warn',
  untracked: 'footwork-pill-muted',
};

export function CameraStage({
  sourceMode,
  onSourceModeChange,
  videoRef,
  canvasRef,
  phase,
  clockText,
  countdownSeconds,
  leftPunches,
  rightPunches,
  totalPunches,
  guardAlert,
  footworkState = 'untracked',
  activeCueText,
  isRecording,
  wakeLockActive,
  cameraError,
  poseStatusMessage,
  replayFileName,
  replayVideoUrl,
  onSelectReplayFile,
  onSwitchToDemo,
}: CameraStageProps) {
  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) {
      onSelectReplayFile(file);
    }
  };

  return (
    <section className="stage-card" aria-label="Training stage">
      <div className="stage-mode-bar" role="tablist" aria-label="Video source mode">
        <button
          type="button"
          role="tab"
          aria-selected={sourceMode === 'camera'}
          className={`mode-tab ${sourceMode === 'camera' ? 'mode-tab-active' : ''}`}
          onClick={() => onSourceModeChange('camera')}
        >
          Camera
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={sourceMode === 'demo'}
          className={`mode-tab ${sourceMode === 'demo' ? 'mode-tab-active' : ''}`}
          onClick={() => onSourceModeChange('demo')}
        >
          Demo
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={sourceMode === 'replay'}
          className={`mode-tab ${sourceMode === 'replay' ? 'mode-tab-active' : ''}`}
          onClick={() => onSourceModeChange('replay')}
        >
          Replay
        </button>
      </div>

      <div className="stage-viewport">
        {sourceMode !== 'demo' && (
          <video
            ref={videoRef}
            className={`stage-video ${sourceMode === 'camera' ? 'stage-video-mirrored' : ''}`}
            playsInline
            muted
            autoPlay
            loop={sourceMode === 'replay'}
            src={sourceMode === 'replay' ? (replayVideoUrl ?? undefined) : undefined}
          />
        )}

        <canvas
          ref={canvasRef}
          className="stage-canvas"
          width={360}
          height={480}
          aria-hidden="true"
        />

        <div className="hud-top">
          <div className="hud-badges">
            <span className={`phase-pill phase-pill-${phase}`}>
              {PHASE_LABELS[phase]}
            </span>
            {isRecording && (
              <span className="rec-pill" aria-label="Recording round video">
                REC
              </span>
            )}
            {wakeLockActive && (
              <span className="wakelock-pill">Screen Awake</span>
            )}
          </div>
          <div className="round-clock tabular" aria-label="Round timer">
            {clockText}
          </div>
        </div>

        {phase === 'countdown' && countdownSeconds > 0 && (
          <div
            className="countdown-overlay"
            role="status"
            aria-live="assertive"
            aria-label={`Hands up, starting in ${countdownSeconds}`}
          >
            <span className="countdown-label">HANDS UP</span>
            <span className="countdown-number tabular">{countdownSeconds}</span>
          </div>
        )}

        {activeCueText && (
          <div className="cue-banner" role="status" aria-live="polite">
            {activeCueText}
          </div>
        )}

        {sourceMode === 'camera' && cameraError && (
          <div className="stage-fallback" role="alert">
            <p className="stage-fallback-text">{cameraError}</p>
            <button
              type="button"
              className="btn btn-primary btn-compact"
              onClick={onSwitchToDemo}
            >
              Switch to Demo Mode
            </button>
          </div>
        )}

        {sourceMode === 'camera' && !cameraError && poseStatusMessage && (
          <div className="stage-status-note" role="status">
            <span>{poseStatusMessage}</span>
            <button
              type="button"
              className="btn btn-secondary btn-compact"
              onClick={onSwitchToDemo}
            >
              Use Demo Mode
            </button>
          </div>
        )}

        {sourceMode === 'replay' && !replayVideoUrl && (
          <div className="stage-fallback">
            <p className="stage-fallback-text">
              Upload a local boxing video to analyze punches, guard, and pace.
            </p>
            <label className="btn btn-primary btn-compact file-upload-label">
              Upload Round Video
              <input
                type="file"
                accept="video/*"
                aria-label="Upload round video"
                className="sr-only"
                onChange={handleFileChange}
              />
            </label>
          </div>
        )}

        <div className="hud-bottom" aria-label="Live telemetry">
          <div className="hud-stat">
            <span className="hud-stat-label">L</span>
            <span className="hud-stat-value tabular">{leftPunches}</span>
          </div>
          <div className="hud-stat hud-stat-total">
            <span className="hud-stat-label">Punches</span>
            <span className="hud-stat-value tabular">{totalPunches}</span>
          </div>
          <div className="hud-stat">
            <span className="hud-stat-label">R</span>
            <span className="hud-stat-value tabular">{rightPunches}</span>
          </div>
          <div className="hud-status-pills">
            <div
              className={`guard-pill ${guardAlert ? 'guard-pill-alert' : 'guard-pill-ok'}`}
            >
              {guardAlert ? 'Hands Up!' : 'Guard Tight'}
            </div>
            <div
              className={`footwork-pill ${FOOTWORK_PILL_CLASSES[footworkState]}`}
              aria-label="Footwork status"
            >
              {FOOTWORK_LABELS[footworkState]}
            </div>
          </div>
        </div>
      </div>

      {sourceMode === 'replay' && replayVideoUrl && (
        <div className="replay-toolbar">
          <span className="replay-filename">
            Loaded: {replayFileName ?? 'Local clip'}
          </span>
          <label className="btn btn-secondary btn-compact file-upload-label">
            Replace Video
            <input
              type="file"
              accept="video/*"
              aria-label="Upload round video"
              className="sr-only"
              onChange={handleFileChange}
            />
          </label>
        </div>
      )}
    </section>
  );
}
