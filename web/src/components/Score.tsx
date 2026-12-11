import type { ScoreBreakdown } from '../score';

interface Props {
  score: ScoreBreakdown | null;
}

/** Color band for a 0-100 sub-score. */
function bandClass(v: number): string {
  return v >= 80 ? 'good' : v >= 50 ? 'ok' : 'bad';
}

/** Final score for a singing pass: timing + pitch, with a detail line. */
export function Score({ score }: Props) {
  if (!score) return null;
  return (
    <div className="score">
      <div className="cell overall">
        <div className="label">score</div>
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
