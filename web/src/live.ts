import { PitchDetector, DEFAULT_PITCH, type PitchResult } from './pitch/pyin';

export interface PitchPoint {
  /** AudioContext time at the center of the analysis window. */
  t: number;
  f0: number;
}

/** Parameters for the adaptive energy gate. */
export interface GateParams {
  /** Absolute RMS floor; the gate threshold never drops below this. */
  minRms: number;
  /** Threshold is also `rel * peak` (a fraction of the loud reference). */
  rel: number;
  /** Per-chunk multiplicative decay of the peak (0..1; closer to 1 = slower). */
  decay: number;
}

export const DEFAULT_GATE: GateParams = {
  minRms: 0.01,
  rel: 0.15,
  decay: 0.995,
};

/** Parameters for pitch-change stability (rejects transient onset spikes). */
export interface StabilityParams {
  /** A jump within this many cents of the current pitch is accepted at once. */
  smallJumpCents: number;
  /** A larger jump must stay within this many cents to be confirmed. */
  confirmCents: number;
  /** Consecutive confirming frames required to accept a large jump. */
  confirmFrames: number;
  /** Median window (in accepted pitches) used to smooth the emitted pitch. */
  medianWindow: number;
}

export const DEFAULT_STABILITY: StabilityParams = {
  smallJumpCents: 200,
  confirmCents: 150,
  confirmFrames: 3,
  medianWindow: 3,
};

/** Absolute pitch distance between two frequencies, in cents. */
function centsBetween(a: number, b: number): number {
  return 1200 * Math.log2(a / b);
}

/** Median of a small array of numbers. */
function median(a: number[]): number {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Runs the NSDF detector on a rolling buffer of mic samples, then applies an
 * adaptive energy gate, pitch-change stability, and median smoothing. Feed it
 * the fixed-size chunks from MicCapture; it returns a pitch estimate when it
 * has a full analysis window, the frame is voiced, it clears the gate, and the
 * pitch is a stable (non-transient) change.
 *
 * Energy gate: tracks a slow-decaying peak of the input RMS (a proxy for
 * "how loud the singing is"), floored at `minRms`. A frame is accepted only
 * if its RMS is at or above `max(minRms, rel * peak)`. This suppresses the
 * spurious pitches the detector produces from ambient noise.
 *
 * Stability: a pitch that jumps more than `smallJumpCents` from the current
 * pitch is a candidate, accepted only after it persists for `confirmFrames`
 * consecutive frames (within `confirmCents`). This rejects the onset transient
 * that makes the top of a high note spike to the top of the chart.
 *
 * Smoothing: the emitted pitch is the median of the last `medianWindow`
 * accepted pitches, removing any residual 1-frame spike and general jitter.
 */
export class LivePitch {
  private readonly buf: Float32Array;
  private fill = 0;
  private readonly params: typeof DEFAULT_PITCH & { sampleRate: number };
  private readonly frameSize: number;
  private readonly detector: PitchDetector;
  private readonly gate: GateParams;
  private readonly stab: StabilityParams;
  private accepted: number | null = null;
  private candidate: number | null = null;
  private candidateCount = 0;
  private emitHistory: number[] = [];

  /** Most recent detector result (voiced or not) — for diagnostics. */
  last: PitchResult | null = null;
  /** Current gate threshold — for diagnostics/tuning. */
  threshold = 0;
  /** Current slow-decaying peak (loud reference) — for diagnostics/tuning. */
  peak: number;

  constructor(
    sampleRate: number,
    gate: GateParams = DEFAULT_GATE,
    stab: StabilityParams = DEFAULT_STABILITY,
  ) {
    this.params = { sampleRate, ...DEFAULT_PITCH };
    this.frameSize = DEFAULT_PITCH.frameSize;
    this.detector = new PitchDetector(this.params);
    this.gate = gate;
    this.stab = stab;
    this.peak = 0;
    // Holds at least one frame plus a few chunks of history.
    this.buf = new Float32Array(Math.max(8192, this.frameSize * 4));
  }

  processChunk(t: number, chunk: Float32Array): PitchPoint | null {
    const n = chunk.length;
    if (this.fill + n >= this.buf.length) {
      // Drop the oldest samples.
      const keep = this.buf.length - n;
      this.buf.copyWithin(0, this.fill - keep);
      this.fill = keep;
    }
    this.buf.set(chunk, this.fill);
    this.fill += n;
    if (this.fill < this.frameSize) return null;

    const start = this.fill - this.frameSize;
    const window = this.buf.subarray(start, start + this.frameSize);
    const r = this.detector.detect(window);
    this.last = r;
    if (!r.voiced) {
      this.voidCandidate();
      return null;
    }

    // Adaptive energy gate (see class doc).
    this.peak = Math.max(this.peak * this.gate.decay, r.rms, this.gate.minRms);
    this.threshold = Math.max(this.gate.minRms, this.peak * this.gate.rel);
    if (r.rms < this.threshold) {
      this.voidCandidate();
      return null;
    }

    // Pitch-change stability + smoothing (see class doc).
    const f0 = r.f0;
    const tCenter = t - this.frameSize / 2 / this.params.sampleRate;

    if (this.candidate !== null) {
      if (Math.abs(centsBetween(f0, this.candidate)) <= this.stab.confirmCents) {
        this.candidateCount++;
        if (this.candidateCount >= this.stab.confirmFrames) {
          const a = this.candidate;
          this.accepted = a;
          this.candidate = null;
          this.candidateCount = 0;
          return { t: tCenter, f0: this.emit(a) };
        }
        return null; // still confirming
      }
      // Not confirmed — void the candidate and re-evaluate f0 below.
      this.candidate = null;
      this.candidateCount = 0;
    }

    const ref = this.accepted;
    if (ref !== null && Math.abs(centsBetween(f0, ref)) <= this.stab.smallJumpCents) {
      // Continuation or small change: accept immediately.
      this.accepted = f0;
      return { t: tCenter, f0: this.emit(f0) };
    }

    // Large jump (or no reference yet): start a candidate, confirm next frames.
    this.candidate = f0;
    this.candidateCount = 1;
    return null;
  }

  /** Record an accepted pitch and return the median-smoothed value. */
  private emit(f0: number): number {
    this.emitHistory.push(f0);
    while (this.emitHistory.length > this.stab.medianWindow) this.emitHistory.shift();
    return median(this.emitHistory);
  }

  private voidCandidate(): void {
    this.candidate = null;
    this.candidateCount = 0;
    this.emitHistory = [];
  }
}
