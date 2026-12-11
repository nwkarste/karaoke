import { detectPitch, DEFAULT_PITCH, type PitchResult } from './pitch/pyin';

export interface PitchPoint {
  /** AudioContext time at the center of the analysis window. */
  t: number;
  f0: number;
}

/** Parameters for the adaptive energy gate. */
export interface GateParams {
  /** Absolute RMS floor; the gate threshold never drops below this. */
  minRms: number;
  /** Threshold is also `rel * peakRms` (a fraction of the loud reference). */
  rel: number;
  /** Per-chunk multiplicative decay of peakRms (0..1; closer to 1 = slower). */
  decay: number;
}

export const DEFAULT_GATE: GateParams = {
  minRms: 0.01,
  rel: 0.15,
  decay: 0.995,
};

/**
 * Runs the NSDF detector on a rolling buffer of mic samples and applies an
 * adaptive energy gate. Feed it the fixed-size chunks from MicCapture; it
 * returns a pitch estimate when it has a full analysis window, the frame is
 * voiced, and it clears the gate.
 *
 * The gate tracks a slow-decaying peak of the input RMS — a proxy for "how
 * loud the singing is" — floored at `minRms`. A frame is accepted only if its
 * RMS is at or above `max(minRms, rel * peakRms)`. This suppresses the
 * spurious pitches the detector produces from ambient noise when nobody is
 * singing: right after a loud note the peak (and thus the gate) stays high
 * enough to block the noise floor, and it settles back to `minRms` when the
 * room goes quiet.
 */
export class LivePitch {
  private readonly buf: Float32Array;
  private fill = 0;
  private readonly params: typeof DEFAULT_PITCH & { sampleRate: number };
  private readonly frameSize: number;
  private readonly gate: GateParams;

  /** Most recent detector result (voiced or not) — for diagnostics. */
  last: PitchResult | null = null;
  /** Current gate threshold — for diagnostics/tuning. */
  threshold = 0;
  /** Current slow-decaying peak (loud reference) — for diagnostics/tuning. */
  peak: number;

  constructor(sampleRate: number, gate: GateParams = DEFAULT_GATE) {
    this.params = { sampleRate, ...DEFAULT_PITCH };
    this.frameSize = DEFAULT_PITCH.frameSize;
    this.gate = gate;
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
    const r = detectPitch(window, this.params);
    this.last = r;
    if (!r.voiced) return null;

    // Adaptive energy gate (see class doc).
    this.peak = Math.max(this.peak * this.gate.decay, r.rms, this.gate.minRms);
    this.threshold = Math.max(this.gate.minRms, this.peak * this.gate.rel);
    if (r.rms < this.threshold) return null;

    // The estimate describes the center of the analysis window.
    const tCenter = t - this.frameSize / 2 / this.params.sampleRate;
    return { t: tCenter, f0: r.f0 };
  }
}
