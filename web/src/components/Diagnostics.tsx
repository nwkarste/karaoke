import type { PitchResult } from '../pitch/pyin';
import type { WorkletDebug } from '../audio/mic';
import type { ScoreBreakdown } from '../score';

/** The live score, augmented with the point/position context for debugging. */
export interface ScoreDebug extends ScoreBreakdown {
  /** Total sung points buffered so far (scorePointsRef length). */
  points: number;
  /** Current song position in seconds. */
  pos: number;
}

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
  score: ScoreDebug | null;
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
  // buf = bytes accumulated toward the next chunk (0..CHUNK) — NOT the song
  // position (that's the `@ …s` in the score line below).
  const wl = d.worklet
    ? `wl ${d.worklet.calls} calls · in ${d.worklet.channels}ch/${d.worklet.samples}s · buf ${d.worklet.pos}`
    : 'wl silent';
  // gate = adaptive energy gate: open/closed + the RMS vs the threshold.
  const gate =
    d.gate && d.last
      ? `gate ${d.last.rms >= d.gate.threshold ? 'open' : 'closed'} · rms ${d.last.rms.toFixed(3)} · thr ${d.gate.threshold.toFixed(3)}`
      : 'gate —';
  // score = live score breakdown + the point/position context, for debugging
  // why the score is (or isn't) moving. pts = buffered / landed on a note.
  const sc = d.score;
  const score = sc
    ? `score ${sc.overall.toFixed(0)} (cov ${sc.coverage.toFixed(0)} · acc ${sc.accuracy.toFixed(0)} · pts ${sc.points}/${sc.pointsScored} · notes ${sc.notesSung}/${sc.notesTotal} · ${sc.avgCents.toFixed(0)}¢) @ ${sc.pos.toFixed(1)}s`
    : 'score —';
  return (
    <>
      <div className="diag">
        mic: on · ctx {d.state} · {d.sampleRate}Hz · {wl} · {d.chunks} chunks · level {levelPct}% · {gate} · {det}
      </div>
      <div className="diag">{score}</div>
      {d.workletError && (
        <div className="diag diag-err">⚠ worklet: {d.workletError}</div>
      )}
    </>
  );
}
