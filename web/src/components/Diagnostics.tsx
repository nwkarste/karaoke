import type { PitchResult } from '../pitch/pyin';
import type { WorkletDebug } from '../audio/mic';

export interface DiagnosticsData {
  active: boolean;
  chunks: number;
  sampleRate: number;
  state: AudioContextState;
  worklet: WorkletDebug | null;
  workletError: string | null;
  level: number; // 0..1 RMS of the latest chunk
  last: PitchResult | null;
  gate: { peak: number; threshold: number } | null;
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
    ? `${last.voiced ? `voiced ${last.f0.toFixed(0)}Hz` : 'unvoiced'} · clarity ${last.clarity.toFixed(2)} · hi ${(last.highBand ?? 0).toFixed(2)} · flat ${(last.flatness ?? 0).toFixed(2)}`
    : 'no frames yet';
  // wl = worklet heartbeat: process() call count + shape of the mic input.
  const wl = d.worklet
    ? `wl ${d.worklet.calls} calls · in ${d.worklet.channels}ch/${d.worklet.samples}s · pos ${d.worklet.pos}`
    : 'wl silent';
  // gate = adaptive energy gate: open/closed + the RMS vs the threshold.
  const gate =
    d.gate && d.last
      ? `gate ${d.last.rms >= d.gate.threshold ? 'open' : 'closed'} · rms ${d.last.rms.toFixed(3)} · thr ${d.gate.threshold.toFixed(3)}`
      : 'gate —';
  return (
    <>
      <div className="diag">
        mic: on · ctx {d.state} · {d.sampleRate}Hz · {wl} · {d.chunks} chunks · level {levelPct}% · {gate} · {det}
      </div>
      {d.workletError && (
        <div className="diag diag-err">⚠ worklet: {d.workletError}</div>
      )}
    </>
  );
}
