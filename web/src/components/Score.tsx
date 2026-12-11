import { scoreToStars, type ScoreBreakdown } from '../score';

interface Props {
  score: ScoreBreakdown | null;
  finished: boolean;
  /** Title of the next queued song, shown on the end screen (auto-advance). */
  upNext?: string | null;
}

/** Color band for a 0-100 sub-score. */
function bandClass(v: number): string {
  return v >= 80 ? 'good' : v >= 50 ? 'ok' : 'bad';
}

/** Render 5 stars, filled up to the rating. */
function starRow(n: number): string {
  return '★'.repeat(n) + '☆'.repeat(5 - n);
}

/** Final score for a singing pass: timing + pitch, with a detail line. When
 * `finished`, shows a noraebang-style end screen with a star rating. */
export function Score({ score, finished, upNext }: Props) {
  if (!score) return null;
  const rating = scoreToStars(score.overall);
  return (
    <div className={`score${finished ? ' score-final' : ''}`}>
      {finished && (
        <div className="score-final-header">
          <span className="score-stars" aria-label={`${rating} out of 5 stars`}>
            {starRow(rating)}
          </span>
        </div>
      )}
      {finished && upNext && (
        <div className="score-upnext">Up next: {upNext}</div>
      )}
      <div className="cell overall">
        <div className="label">{finished ? 'final score' : 'score'}</div>
        <div className={`value ${bandClass(score.overall)}`}>
          {score.overall.toFixed(0)}
        </div>
      </div>
      <div className="cell">
        <div className="label">timing</div>
        <div className={`value ${bandClass(score.coverage)}`}>
          {score.coverage.toFixed(0)}
        </div>
      </div>
      <div className="cell">
        <div className="label">pitch</div>
        <div className={`value ${bandClass(score.accuracy)}`}>
          {score.accuracy.toFixed(0)}
        </div>
      </div>
      <div className="cell">
        <div className="label">detail</div>
        <div className="value small">
          {score.notesSung}/{score.notesTotal} notes · {score.avgCents.toFixed(0)}¢ avg
        </div>
      </div>
    </div>
  );
}
