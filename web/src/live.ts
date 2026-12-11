import { detectPitch, DEFAULT_PITCH, type PitchResult } from './pitch/pyin';

export interface PitchPoint {
  /** AudioContext time at the center of the analysis window. */
  t: number;
  f0: number;
}

/**
 * Runs pYIN on a rolling buffer of mic samples. Feed it the fixed-size
 * chunks from MicCapture; it returns a pitch estimate when it has a full
 * analysis window and the frame is voiced.
 */
export class LivePitch {
  private readonly buf: Float32Array;
  private fill = 0;
  private readonly params: typeof DEFAULT_PITCH & { sampleRate: number };
  private readonly frameSize: number;

  /** Most recent detector result (voiced or not) — for diagnostics. */
  last: PitchResult | null = null;

  constructor(sampleRate: number) {
    this.params = { sampleRate, ...DEFAULT_PITCH };
    this.frameSize = DEFAULT_PITCH.frameSize;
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

    // The estimate describes the center of the analysis window.
    const tCenter = t - this.frameSize / 2 / this.params.sampleRate;
    return { t: tCenter, f0: r.f0 };
  }
}
