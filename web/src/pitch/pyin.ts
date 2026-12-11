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
}

export interface PitchResult {
  f0: number; // 0 when unvoiced
  voiced: boolean;
  clarity: number; // 0..1, how distinct the pitch is
  rms: number; // RMS of the analyzed window (for downstream gating)
}

export const DEFAULT_PITCH: Omit<PitchParams, 'sampleRate'> = {
  frameSize: 2048,
  minFreq: 65, // C2
  maxFreq: 1050,
  clarity: 0.9,
};

// Global NSDF maximum below this is treated as unvoiced.
const MIN_CLARITY = 0.3;
// RMS below this is treated as silence.
const MIN_RMS = 1e-4;

export function detectPitch(x: Float32Array, p: PitchParams): PitchResult {
  const fs = p.sampleRate;

  // RMS of the window (exposed for downstream gating) + silence guard.
  let energy = 0;
  for (let j = 0; j < x.length; j++) energy += x[j] * x[j];
  const rms = Math.sqrt(energy / x.length);
  if (rms < MIN_RMS) {
    return { f0: 0, voiced: false, clarity: 0, rms };
  }

  const tauMin = Math.max(2, Math.floor(fs / p.maxFreq));
  const tauMax = Math.min(x.length - 2, Math.ceil(fs / p.minFreq));
  if (tauMax <= tauMin) return { f0: 0, voiced: false, clarity: 0, rms };

  const w = x.length - tauMax - 1; // correlation window width
  if (w <= 0) return { f0: 0, voiced: false, clarity: 0, rms };

  // Sliding energy E[k] = sum_{j=0}^{w-1} x[j+k]^2.
  const x2 = new Float32Array(x.length);
  for (let j = 0; j < x.length; j++) x2[j] = x[j] * x[j];
  const e = new Float32Array(tauMax + 1);
  let running = 0;
  for (let j = 0; j < w; j++) running += x2[j];
  e[0] = running;
  for (let k = 1; k <= tauMax; k++) {
    running += x2[k + w - 1] - x2[k - 1];
    e[k] = running;
  }

  // NSDF(tau) = 2*r(tau) / (E(0) + E(tau)).
  const nsdf = new Float32Array(tauMax + 1);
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

  if (nMax < MIN_CLARITY) return { f0: 0, voiced: false, clarity: 0, rms };

  // Key maxima: local maxima of NSDF.
  const keyMaxima: number[] = [];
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
  return { f0: fs / tau, voiced: true, clarity: Math.min(1, nsdf[tauBest]), rms };
}
