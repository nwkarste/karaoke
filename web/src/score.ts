// Final-score computation for a singing pass. Pure, DOM-free, Node-testable.
//
// The score has two components, matching what a singer cares about:
//   1. TIMING  — was there sung input at the right times? Measured as the
//      fraction of the reference note time that has sung coverage.
//   2. PITCH   — how close was the sung pitch to the target? Measured as the
//      mean absolute cent deviation of the sung points that land on a note.
//
// Both are mapped to 0-100 and combined with a configurable weight.

import type { PitchPoint } from './live';
import { noteAt, type Reference } from './reference';

/**
 * Map a 0-100 score to a 0-5 star rating (noraebang-style end screen).
 */
export function scoreToStars(score: number): number {
  if (score >= 85) return 5;
  if (score >= 72) return 4;
  if (score >= 58) return 3;
  if (score >= 40) return 2;
  if (score >= 22) return 1;
  return 0;
}

export interface ScoreBreakdown {
  /** 0-100: fraction of reference note time that has sung coverage. */
  coverage: number;
  /** 0-100: how close the sung pitch was to the target (mean |deviation|). */
  accuracy: number;
  /** 0-100: weighted combination of coverage and accuracy. */
  overall: number;
  /** Total number of reference notes. */
  notesTotal: number;
  /** Number of notes with at least `minNoteCoverage` sung coverage. */
  notesSung: number;
  /** Mean absolute cent deviation over the scored points. */
  avgCents: number;
  /** Number of sung points that landed on a reference note. */
  pointsScored: number;
}

export interface ScoreParams {
  /** Each sung point is treated as covering this many seconds of audio. */
  pointSpan: number;
  /** A note counts as "sung" if >= this fraction of its duration is covered. */
  minNoteCoverage: number;
  /** Points deducted per cent of mean deviation (250¢ -> 0 at 0.4). */
  pointsPerCent: number;
  /** Relative weight of timing (coverage) in the overall score (0-1). */
  coverageWeight: number;
  /**
   * Score pitch by the minimum distance within an octave, so a note sung an
   * octave off counts as in tune. On by default: robust to reference notes
   * CREPE placed an octave off, and to singers who sing in a different
   * octave.
   */
  octaveInsensitive: boolean;
}

export const DEFAULT_SCORE: ScoreParams = {
  pointSpan: 0.05,
  minNoteCoverage: 0.4,
  pointsPerCent: 0.4,
  coverageWeight: 0.5,
  octaveInsensitive: true,
};

/**
 * Octave-wrapped cent distance: the minimum distance within one octave,
 * always in [0, 600]. An octave off = 0. The `% 1200` wraps the raw distance
 * into a single octave first — without it, a pitch more than an octave off
 * (d > 1200) makes `1200 - d` negative, which would corrupt the score.
 */
function octaveCents(f0: number, f0t: number): number {
  const d = Math.abs(1200 * Math.log2(f0 / f0t)) % 1200;
  return Math.min(d, 1200 - d);
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, x));
}

/**
 * Measure of the union of intervals `[t - span/2, t + span/2]` (for each sung
 * time) clipped to `[start, end]`. Overlapping coverage is counted once.
 */
function coveredTime(
  times: number[],
  start: number,
  end: number,
  span: number,
): number {
  if (times.length === 0) return 0;
  const half = span / 2;
  const ivs: Array<[number, number]> = [];
  for (const t of times) {
    const a = Math.max(start, t - half);
    const b = Math.min(end, t + half);
    if (b > a) ivs.push([a, b]);
  }
  ivs.sort((x, y) => x[0] - y[0]);
  let total = 0;
  let curS = -Infinity;
  let curE = -Infinity;
  for (const [a, b] of ivs) {
    if (a > curE) {
      if (curE > curS) total += curE - curS;
      curS = a;
      curE = b;
    } else {
      curE = Math.max(curE, b);
    }
  }
  if (curE > curS) total += curE - curS;
  return total;
}

/**
 * Score a singing pass against a reference.
 *
 * `points` is the mic-captured pitch history for the session. It is sorted by
 * `t` internally: a track seek/reload can jump the clock backwards, leaving
 * points out of order, which would stall the two-pointer sweep below and score
 * 0 coverage even when the singer was on time.
 */
export function computeScore(
  ref: Reference,
  points: PitchPoint[],
  params: ScoreParams = DEFAULT_SCORE,
): ScoreBreakdown {
  const {
    pointSpan,
    minNoteCoverage,
    pointsPerCent,
    coverageWeight,
    octaveInsensitive,
  } = params;
  const notes = ref.notes;
  const half = pointSpan / 2;
  // Points arrive in time order except after a seek/reload jumps the
  // clock backwards. Only pay for a sorted copy when actually unsorted
  // (one O(n) scan vs O(n log n) sort every 250 ms on ~5.5k points).
  let sorted = true;
  for (let i = 1; i < points.length; i++) {
    if (points[i - 1].t > points[i].t) {
      sorted = false;
      break;
    }
  }
  const pts = sorted ? points : [...points].sort((a, b) => a.t - b.t);

  // --- Timing: covered fraction of each note's duration ---------------------
  let totalCovered = 0;
  let totalNoteTime = 0;
  let notesSung = 0;
  // Two-pointer sweep: notes and points are both sorted by time.
  let pIdx = 0;
  for (const n of notes) {
    const dur = n.end - n.start;
    totalNoteTime += dur;
    const loT = n.start - half;
    const hiT = n.end + half;
    while (pIdx < pts.length && pts[pIdx].t < loT) pIdx++;
    const times: number[] = [];
    for (let i = pIdx; i < pts.length && pts[i].t <= hiT; i++) {
      times.push(pts[i].t);
    }
    const cov = coveredTime(times, n.start, n.end, pointSpan);
    totalCovered += cov;
    if (dur > 0 && cov / dur >= minNoteCoverage) notesSung++;
  }
  const coverage = totalNoteTime > 0 ? clamp((100 * totalCovered) / totalNoteTime, 0, 100) : 0;

  // --- Pitch: mean absolute cent deviation over points that land on a note --
  let centSum = 0;
  let pointsScored = 0;
  for (const p of pts) {
    const note = noteAt(ref, p.t);
    if (!note) continue;
    centSum += octaveInsensitive
      ? octaveCents(p.f0, note.f0)
      : Math.abs(1200 * Math.log2(p.f0 / note.f0));
    pointsScored++;
  }
  const avgCents = pointsScored > 0 ? centSum / pointsScored : 0;
  const accuracy =
    pointsScored > 0 ? clamp(100 - avgCents * pointsPerCent, 0, 100) : 0;

  const overall = clamp(
    coverage * coverageWeight + accuracy * (1 - coverageWeight),
    0,
    100,
  );

  return {
    coverage,
    accuracy,
    overall,
    notesTotal: notes.length,
    notesSung,
    avgCents,
    pointsScored,
  };
}
