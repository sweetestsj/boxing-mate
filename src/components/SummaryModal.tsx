import type { CornermanSummary } from '../core/types';

export interface SummaryModalProps {
  summary: CornermanSummary;
  isSpeaking: boolean;
  voiceEnabled: boolean;
  recordedVideoUrl: string | null;
  onToggleSpeech: () => void;
  onNextRound: () => void;
  onDone: () => void;
}

function formatClockDuration(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, Math.round(seconds)) : 0;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function formatTitleCase(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export function SummaryModal({
  summary,
  isSpeaking,
  voiceEnabled,
  recordedVideoUrl,
  onToggleSpeech,
  onNextRound,
  onDone,
}: SummaryModalProps) {
  const { scorecard, headline, spokenText, strengths, improvements } = summary;
  const headMovementLabel = formatTitleCase(scorecard.headMovement);
  const footworkRating = scorecard.footworkRating ?? 'untracked';
  const stanceBalancePercent = scorecard.stanceBalancePercent ?? 100;
  const detectedStance = scorecard.detectedStance ?? 'unknown';

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="summary-modal-title"
    >
      <div className="modal-sheet">
        <header className="modal-header">
          <div>
            <p className="modal-eyebrow">Cornerman Breakdown</p>
            <h2 id="summary-modal-title" className="modal-title">
              {headline}
            </h2>
          </div>
          {scorecard.grade && (
            <span className="grade-pill" aria-label={`Round grade ${scorecard.grade}`}>
              {scorecard.grade}
            </span>
          )}
        </header>

        <section className="spoken-card" aria-label="Spoken breakdown">
          <p className="spoken-text">{spokenText}</p>
          <div className="spoken-actions">
            <button
              type="button"
              className="btn btn-secondary btn-compact"
              onClick={onToggleSpeech}
              disabled={!voiceEnabled && !isSpeaking}
            >
              {isSpeaking ? 'Stop Audio' : 'Replay Breakdown'}
            </button>
            {!voiceEnabled && (
              <span className="muted-hint">Voice muted in settings</span>
            )}
          </div>
        </section>

        <dl className="scorecard-grid" aria-label="Round scorecard">
          <div className="scorecard-cell">
            <dt className="scorecard-label">Time Worked</dt>
            <dd className="scorecard-value tabular">
              {formatClockDuration(scorecard.elapsedSeconds)}{' '}
              <span className="scorecard-sub">
                / {formatClockDuration(scorecard.roundDurationSeconds)}
              </span>
            </dd>
          </div>
          <div className="scorecard-cell">
            <dt className="scorecard-label">Punches (L / R)</dt>
            <dd className="scorecard-value tabular">
              {scorecard.totalPunches}{' '}
              <span className="scorecard-sub">
                ({scorecard.leftPunches}L / {scorecard.rightPunches}R)
              </span>
            </dd>
          </div>
          <div className="scorecard-cell">
            <dt className="scorecard-label">Guard Discipline</dt>
            <dd className="scorecard-value tabular">
              {Math.round(scorecard.guardDisciplinePercent)}%
            </dd>
          </div>
          <div className="scorecard-cell">
            <dt className="scorecard-label">Pace Drop-Off</dt>
            <dd className="scorecard-value tabular">
              {Math.round(scorecard.paceDropOffPercent)}%
            </dd>
          </div>
          <div className="scorecard-cell">
            <dt className="scorecard-label">Head Movement</dt>
            <dd className="scorecard-value">{headMovementLabel}</dd>
          </div>
          <div className="scorecard-cell">
            <dt className="scorecard-label">Guard Drops</dt>
            <dd className="scorecard-value tabular">{scorecard.guardDrops}</dd>
          </div>
          <div className="scorecard-cell scorecard-cell-wide">
            <dt className="scorecard-label">Footwork</dt>
            <dd className="scorecard-value tabular">
              {footworkRating === 'untracked' ? (
                'Feet out of frame'
              ) : (
                <>
                  {formatTitleCase(footworkRating)}{' '}
                  <span className="scorecard-sub">
                    ({Math.round(stanceBalancePercent)}% balance
                    {detectedStance !== 'unknown'
                      ? ` · ${formatTitleCase(detectedStance)}`
                      : ''}
                    )
                  </span>
                </>
              )}
            </dd>
          </div>
        </dl>

        <div className="feedback-columns">
          <section className="feedback-block">
            <h3 className="feedback-heading">What Worked</h3>
            <ul className="feedback-list">
              {strengths.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </section>

          <section className="feedback-block">
            <h3 className="feedback-heading">Next Round Focus</h3>
            <ul className="feedback-list">
              {improvements.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </section>
        </div>

        {recordedVideoUrl && (
          <a
            href={recordedVideoUrl}
            download="boxing-mate-round.webm"
            className="btn btn-secondary download-btn"
          >
            Download Round Video
          </a>
        )}

        <footer className="modal-actions">
          <button
            type="button"
            className="btn btn-primary btn-ergonomic"
            onClick={onNextRound}
          >
            Next Round
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-ergonomic"
            onClick={onDone}
          >
            Done
          </button>
        </footer>
      </div>
    </div>
  );
}
