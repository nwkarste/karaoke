import type { PitchResult } from '../pitch/pyin';

export interface DiagnosticsData {
  active: boolean;
  chunks: number;
  sampleRate: number;
  state: AudioContextState;
  level: number; // 0..1 RMS of the latest chunk
  last: PitchResult | null;
}

/**
 * A one-line view of the live audio chain, for diagnosing why pitch is (or
 * isn't) being detected:
 *   chunks  — is the AudioWorklet streaming samples?
 *   level   — is there actual signal from the mic?
 *   last    — what is the detector deciding (clarity + voiced)?
 */
export function Diagnostics({ d }: { d: DiagnosticsData }) {
  if (!d.active) {
    return <div className="diag muted">mic: off</div>;
  }
  const levelPct = Math.round(d.level * 100);
  const last = d.last;
  const det = last
    ? last.voiced
      ? `voiced ${last.f0.toFixed(0)}Hz · clarity ${last.clarity.toFixed(2)}`
      : `unvoiced · clarity ${last.clarity.toFixed(2)}`
    : 'no frames yet';
  return (
    <div className="diag">
      mic: on · ctx {d.state} · {d.sampleRate}Hz · {d.chunks} chunks · level {levelPct}% · {det}
    </div>
  );
}
