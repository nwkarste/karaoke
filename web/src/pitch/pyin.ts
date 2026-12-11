// Pitch detector for the browser, self-contained and Node-testable.
//
// Algorithm: McLeod Pitch Method (MPM) using the Normalized Squared Difference
// Function (NSDF), as in the well-known "pitchy" implementation.
//
//   NSDF(tau) = 2*r(tau) / (E(0) + E(tau))
//
// where r(tau) = sum_j x[j]*x[j+tau] is the autocorrelation and E(k) =
// sum_j x[j+k]^2 is the sliding energy. NSDF is in [-1, 1] and peaks (near +1)
// at the signal's periods. The fundamental is chosen as the highest-frequency
// key maximum (local max) whose NSDF is within `clarity` of the global maximum
// — this resolves the pure-tone ambiguity (a sine has periods at f, f/2, f/3,
// ...) in favor of the tone's own frequency, and picks a voice's fundamental
// over its weaker harmonics.
//
// Pure module — no DOM dependencies, so it is unit-testable in Node.

export interface PitchParams {
  sampleRate: number;
  frameSize: number; // analysis window in samples
  minFreq: number;
  maxFreq: number;
  clarity: number; // a key max must be >= clarity * nMax to be accepted
  maxFlatness: number; // reject frames whose spectral flatness exceeds this
  highBandHz: number; // cutoff for the high-band energy ratio
  maxHighBand: number; // reject frames with more power above highBandHz than this
}

// In-place iterative radix-2 Cooley-Tukey FFT. re/im must be the same power-of-two length.
function fft(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = i + k + len / 2;
        const vr = re[b] * cr - im[b] * ci;
        const vi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - vr; im[b] = im[a] - vi;
        re[a] += vr; im[a] += vi;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}

export interface SpectralStats {
  flatness: number; // ~0 for a peaky/tonal spectrum, ~1 for a flat/noise one
  highBandRatio: number; // fraction of (DC-excluded) power above highBandHz
}

/**
 * Spectral stats from one Hann-windowed FFT:
 *  - flatness: geometric/arithmetic mean of the power spectrum. ~0 for a
 *    peaky/tonal spectrum (voiced), ~1 for a flat/noise-like one.
 *  - highBandRatio: fraction of the (DC-excluded) power above highBandHz.
 *    Voiced notes keep most of their energy in the vocal range; voiceless
 *    sibilants like "S" put most of it far above, so this is high for them.
 */
export function spectralStats(x: Float32Array, fs: number, highBandHz: number): SpectralStats {
  const n = x.length;
  const re = new Float32Array(n);
  const im = new Float32Array(n);
  // Hann window to reduce spectral leakage (which would raise a tone's flatness).
  for (let i = 0; i < n; i++) {
    re[i] = x[i] * (0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1))));
  }
  fft(re, im);
  let sumLog = 0, sumLin = 0, count = 0;
  let highPow = 0, totalPow = 0;
  const highBin = Math.max(1, Math.floor((highBandHz * n) / fs));
  for (let k = 1; k < n / 2; k++) {
    const p = re[k] * re[k] + im[k] * im[k];
    totalPow += p;
    if (k >= highBin) highPow += p;
    if (p > 0) {
      sumLog += Math.log(p);
      sumLin += p;
      count++;
    }
  }
  const flatness = count > 0 ? Math.exp(sumLog / count) / (sumLin / count) : 0;
  const highBandRatio = totalPow > 0 ? highPow / totalPow : 0;
  return { flatness, highBandRatio };
}

export interface PitchResult {
  f0: number; // 0 when unvoiced
  voiced: boolean;
  clarity: number; // 0..1, how distinct the pitch is
  rms: number; // RMS of the analyzed window (for downstream gating)
  flatness: number; // spectral flatness (diagnostics)
  highBand: number; // fraction of power above highBandHz (diagnostics)
}

export const DEFAULT_PITCH: Omit<PitchParams, 'sampleRate'> = {
  frameSize: 2048,
  minFreq: 65, // C2
  maxFreq: 1050,
  clarity: 0.9,
  maxFlatness: 0.1,
  highBandHz: 2500,
  maxHighBand: 0.5,
};

// Global NSDF maximum below this is treated as unvoiced.
const MIN_CLARITY = 0.3;
// RMS below this is treated as silence.
const MIN_RMS = 1e-4;

/**
 * Reusable pitch detector: allocates its analysis buffers once (x2, e, nsdf,
 * FFT re/im) instead of per call, so the mic-capture hot path stops creating
 * ~5 arrays per chunk. The functional `detectPitch` wrapper below remains
 * for one-shot/test use (and allocates per call).
 */
export class PitchDetector {
  private readonly params: PitchParams;
  private readonly x2: Float32Array;
  private readonly e: Float32Array;
  private readonly nsdf: Float32Array;
  private readonly re: Float32Array;
  private readonly im: Float32Array;
  private readonly keyMaxima: number[] = [];

  constructor(params: PitchParams) {
    this.params = params;
    const n = params.frameSize;
    this.x2 = new Float32Array(n);
    this.e = new Float32Array(n + 1);
    this.nsdf = new Float32Array(n + 1);
    this.re = new Float32Array(n);
    this.im = new Float32Array(n);
  }

  detect(x: Float32Array): PitchResult {
    if (x.length > this.x2.length) {
      throw new Error(
        `PitchDetector buffer is ${this.x2.length} samples; got a ${x.length}-sample window`,
      );
    }
    return detectPitchInto(x, this.params, this.x2, this.e, this.nsdf, this.re, this.im, this.keyMaxima);
  }
}

function spectralStatsInto(
  x: Float32Array, fs: number, highBandHz: number,
  re: Float32Array, im: Float32Array,
): SpectralStats {
  const n = x.length;
  for (let i = 0; i < n; i++) {
    re[i] = x[i] * (0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1))));
  }
  for (let i = 0; i < n; i++) im[i] = 0;
  fft(re.subarray(0, n), im.subarray(0, n));
  let sumLog = 0, sumLin = 0, count = 0;
  let highPow = 0, totalPow = 0;
  const highBin = Math.max(1, Math.floor((highBandHz * n) / fs));
  for (let k = 1; k < n / 2; k++) {
    const p = re[k] * re[k] + im[k] * im[k];
    totalPow += p;
    if (k >= highBin) highPow += p;
    if (p > 0) {
      sumLog += Math.log(p);
      sumLin += p;
      count++;
    }
  }
  const flatness = count > 0 ? Math.exp(sumLog / count) / (sumLin / count) : 0;
  const highBandRatio = totalPow > 0 ? highPow / totalPow : 0;
  return { flatness, highBandRatio };
}

function detectPitchInto(
  x: Float32Array, p: PitchParams,
  x2: Float32Array, e: Float32Array, nsdf: Float32Array,
  re: Float32Array, im: Float32Array, keyMaxima: number[],
): PitchResult {
  const fs = p.sampleRate;

  // RMS of the window (exposed for downstream gating) + silence guard.
  let energy = 0;
  for (let j = 0; j < x.length; j++) energy += x[j] * x[j];
  const rms = Math.sqrt(energy / x.length);
  if (rms < MIN_RMS) {
    return { f0: 0, voiced: false, clarity: 0, rms, flatness: 0, highBand: 0 };
  }

  const tauMin = Math.max(2, Math.floor(fs / p.maxFreq));
  const tauMax = Math.min(x.length - 2, Math.ceil(fs / p.minFreq));
  if (tauMax <= tauMin) {
    return { f0: 0, voiced: false, clarity: 0, rms, flatness: 0, highBand: 0 };
  }

  const w = x.length - tauMax - 1; // correlation window width
  if (w <= 0) return { f0: 0, voiced: false, clarity: 0, rms, flatness: 0, highBand: 0 };

  // Sliding energy E[k] = sum_{j=0}^{w-1} x[j+k]^2.
  for (let j = 0; j < x.length; j++) x2[j] = x[j] * x[j];
  let running = 0;
  for (let j = 0; j < w; j++) running += x2[j];
  e[0] = running;
  for (let k = 1; k <= tauMax; k++) {
    running += x2[k + w - 1] - x2[k - 1];
    e[k] = running;
  }

  // NSDF(tau) = 2*r(tau) / (E(0) + E(tau)).
  let nMax = -Infinity;
  let nMaxIdx = -1;
  for (let tau = tauMin; tau <= tauMax; tau++) {
    let r = 0;
    for (let j = 0; j < w; j++) r += x[j] * x[j + tau];
    const denom = e[0] + e[tau];
    const v = denom > 1e-12 ? (2 * r) / denom : 0;
    nsdf[tau] = v;
    if (v > nMax) {
      nMax = v;
      nMaxIdx = tau;
    }
  }

  if (nMax < MIN_CLARITY) {
    return { f0: 0, voiced: false, clarity: 0, rms, flatness: 0, highBand: 0 };
  }

  // Voicing discrimination via spectral stats: reject frames that are
  // noise-like (high flatness) or have most of their energy far above the
  // vocal range (high high-band ratio) — e.g. the voiceless "S" that would
  // otherwise spike to the top of the chart.
  const stats = spectralStatsInto(x, fs, p.highBandHz, re, im);
  if (stats.highBandRatio > p.maxHighBand || stats.flatness > p.maxFlatness) {
    return {
      f0: 0, voiced: false, clarity: 0, rms,
      flatness: stats.flatness, highBand: stats.highBandRatio,
    };
  }

  // Key maxima: local maxima of NSDF (reused buffer).
  keyMaxima.length = 0;
  for (let tau = tauMin; tau <= tauMax; tau++) {
    const left = tau === tauMin ? -Infinity : nsdf[tau - 1];
    const right = tau === tauMax ? -Infinity : nsdf[tau + 1];
    if (nsdf[tau] > left && nsdf[tau] >= right) keyMaxima.push(tau);
  }
  if (keyMaxima.length === 0) keyMaxima.push(nMaxIdx);

  // First (highest-frequency) key max within `clarity` of the global max.
  const gate = p.clarity * nMax;
  let tauBest = keyMaxima[keyMaxima.length - 1];
  for (const tau of keyMaxima) {
    if (nsdf[tau] >= gate) {
      tauBest = tau;
      break;
    }
  }

  // Parabolic interpolation around the chosen peak.
  const xl = nsdf[tauBest - 1];
  const x0 = nsdf[tauBest];
  const xr = nsdf[tauBest + 1];
  const denom2 = xl - 2 * x0 + xr;
  let tau = tauBest;
  if (Math.abs(denom2) > 1e-12) {
    const delta = (xl - xr) / (2 * denom2);
    if (Math.abs(delta) < 1) tau += delta;
  }
  return {
    f0: fs / tau, voiced: true, clarity: Math.min(1, nsdf[tauBest]), rms,
    flatness: stats.flatness, highBand: stats.highBandRatio,
  };
}

/** One-shot pitch detection — allocates per call. Prefer `PitchDetector` in
 * the mic hot path (this is also what the tests use). */
export function detectPitch(x: Float32Array, p: PitchParams): PitchResult {
  const n = Math.max(x.length, p.frameSize);
  return detectPitchInto(
    x, p,
    new Float32Array(n),
    new Float32Array(n + 1),
    new Float32Array(n + 1),
    new Float32Array(n),
    new Float32Array(n),
    [],
  );
}
