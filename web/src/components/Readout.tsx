import type { PitchPoint } from '../live';
import { hzToMidi, midiToName, type RefNote } from '../reference';

interface Props {
  refNote: RefNote | null;
  latest: PitchPoint | null;
  now: number;
}

export function Readout({ refNote, latest, now }: Props) {
  const fresh = latest !== null && now - latest.t < 0.15;
  let cents: number | null = null;
  if (refNote && fresh) {
    cents = 1200 * Math.log2(latest.f0 / refNote.f0);
  }

  const centClass =
    cents === null ? 'muted' : Math.abs(cents) < 25 ? 'good' : Math.abs(cents) < 50 ? 'ok' : 'bad';

  return (
    <div className="readout">
      <div className="cell">
        <div className="label">target</div>
        <div className="value">{refNote ? refNote.name : '—'}</div>
      </div>
      <div className="cell">
        <div className="label">you</div>
        <div className="value">{fresh ? midiToName(hzToMidi(latest.f0)) : '—'}</div>
      </div>
      <div className="cell">
        <div className="label">deviation</div>
        <div className={`value ${centClass}`}>
          {cents === null ? '—' : `${cents > 0 ? '+' : ''}${cents.toFixed(0)}¢`}
        </div>
      </div>
    </div>
  );
}
