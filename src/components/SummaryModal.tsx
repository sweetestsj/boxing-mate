import type { CornermanSummary } from '../core/types';

export interface SummaryModalProps {
  summary: CornermanSummary;
  recordedVideoUrl: string | null;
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
  recordedVideoUrl,
  onNextRound,
  onDone,
}: SummaryModalProps) {
  const { scorecard, headline, strengths, improvements } = summary;
  const headMovementLabel = formatTitleCase(scorecard.headMovement);
  const footworkRating = scorecard.footworkRating ?? 'untracked';
  const stanceBalancePercent = scorecard.stanceBalancePercent ?? 100;
  const detectedStance = scorecard.detectedStance ?? 'unknown';
  const conciseStrengths = strengths.slice(0, 2);
  const conciseImprovements = improvements.slice(0, 2);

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

        <dl className="scorecard-grid" aria-label="Round scorecard">
          <div className="scorecard-cell">
            <dt className="scorecard-label">Worked</dt>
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
            <dt className="scorecard-label">Guard</dt>
            <dd className="scorecard-value tabular">
              {Math.round(scorecard.guardDisciplinePercent)}%{' '}
              <span className="scorecard-sub">
                ({scorecard.guardDrops} {scorecard.guardDrops === 1 ? 'drop' : 'drops'})
              </span>
            </dd>
          </div>
          <div className="scorecard-cell">
            <dt className="scorecard-label">Pace & Head</dt>
            <dd className="scorecard-value tabular">
              {Math.round(scorecard.punchesPerMinute)} PPM{' '}
              <span className="scorecard-sub">· {headMovementLabel}</span>
            </dd>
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
              {conciseStrengths.map((item, idx) => (
                <li key={`${idx}-${item}`}>{item}</li>
              ))}
            </ul>
          </section>

          <section className="feedback-block">
            <h3 className="feedback-heading">Next Round Focus</h3>
            <ul className="feedback-list">
              {conciseImprovements.map((item, idx) => (
                <li key={`${idx}-${item}`}>{item}</li>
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
