// Node-runnable tests for the pYIN detector: `npm test` in web/.
import { detectPitch, DEFAULT_PITCH, PitchDetector, spectralStats } from './pyin';

let failures = 0;
function check(cond: boolean, msg: string): void {
  if (cond) {
    console.log(`ok   ${msg}`);
  } else {
    failures++;
    console.error(`FAIL ${msg}`);
  }
}

const fs = 48000;
const frame = DEFAULT_PITCH.frameSize;
const p = { sampleRate: fs, ...DEFAULT_PITCH };

function sine(freq: number, n = frame, amp = 0.8): Float32Array {
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = amp * Math.sin((2 * Math.PI * freq * i) / fs);
  return x;
}

// Pure tones across the vocal range.
for (const f of [98, 146.83, 220, 293.66, 440, 587.33, 880]) {
  const r = detectPitch(sine(f), p);
  check(r.voiced && Math.abs(r.f0 - f) / f < 0.01, `sine ${f}Hz -> ${r.voiced ? r.f0.toFixed(1) : 'unvoiced'}Hz`);
}

// Voice-like: fundamental + harmonics.
const harm = new Float32Array(frame);
for (let i = 0; i < frame; i++) {
  harm[i] =
    0.8 * Math.sin((2 * Math.PI * 330 * i) / fs) +
    0.4 * Math.sin((2 * Math.PI * 660 * i) / fs) +
    0.2 * Math.sin((2 * Math.PI * 990 * i) / fs);
}
const hr = detectPitch(harm, p);
check(hr.voiced && Math.abs(hr.f0 - 330) < 3, `330Hz + harmonics -> ${hr.voiced ? hr.f0.toFixed(1) : 'unvoiced'}Hz`);

// Sustained tone with 6Hz / ±60-cent vibrato should stay voiced near the center.
const vib = new Float32Array(frame);
for (let i = 0; i < frame; i++) {
  const t = i / fs;
  const cents = 60 * Math.sin(2 * Math.PI * 6 * t);
  vib[i] = 0.8 * Math.sin((2 * Math.PI * 440 * Math.pow(2, cents / 1200) * i) / fs);
}
// A 2048-sample window spans a quarter of the 6Hz vibrato cycle, so the
// estimate locks to the window's dominant frequency, not the center. Assert
// it is voiced and within the vibrato band (440 * 2^(+/-60c) = 425..455.5Hz),
// i.e. the right octave, not below or above.
const vr = detectPitch(vib, p);
check(
  vr.voiced && vr.f0 > 420 && vr.f0 < 460,
  `440Hz vibrato -> ${vr.voiced ? vr.f0.toFixed(1) : 'unvoiced'}Hz`,
);

// Silence and noise must be unvoiced.
check(!detectPitch(new Float32Array(frame), p).voiced, 'silence -> unvoiced');
let seed = 42;
const rnd = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
const noise = new Float32Array(frame);
for (let i = 0; i < frame; i++) noise[i] = (rnd() * 2 - 1) * 0.5;
check(!detectPitch(noise, p).voiced, 'white noise -> unvoiced');

// Spectral flatness: low for a tone (voiced), high for noise (voiceless).
const hf = 2500; // high-band cutoff, matches DEFAULT_PITCH.highBandHz
check(spectralStats(sine(440), fs, hf).flatness < 0.1, `sine flatness low (${spectralStats(sine(440), fs, hf).flatness.toFixed(3)})`);
check(spectralStats(noise, fs, hf).flatness > 0.1, `noise flatness high (${spectralStats(noise, fs, hf).flatness.toFixed(3)})`);

// High-band ratio: low for a tone (energy in the vocal range), high for
// broadband/"S"-like noise (most energy above the vocal range).
check(spectralStats(sine(440), fs, hf).highBandRatio < 0.5, `sine high-band low (${spectralStats(sine(440), fs, hf).highBandRatio.toFixed(3)})`);
check(spectralStats(noise, fs, hf).highBandRatio > 0.5, `noise high-band high (${spectralStats(noise, fs, hf).highBandRatio.toFixed(3)})`);

// A noise-dominated "S"-like signal (a weak tone buried in broadband noise)
// is rejected by the spectral gates, not just the clarity gate.
const sibilant = new Float32Array(frame);
for (let i = 0; i < frame; i++) {
  sibilant[i] = 0.2 * Math.sin((2 * Math.PI * 440 * i) / fs) + (rnd() * 2 - 1) * 0.8;
}
check(!detectPitch(sibilant, p).voiced, 'noise-dominated sibilant -> unvoiced');

// PitchDetector: buffer reuse + size guard.
const det = new PitchDetector(p);
const dSine = det.detect(sine(440));
check(dSine.voiced && Math.abs(dSine.f0 - 440) / 440 < 0.01, `PitchDetector 440Hz -> ${dSine.f0.toFixed(1)}Hz`);
let threw = false;
try {
  det.detect(new Float32Array(frame + 1));
} catch {
  threw = true;
}
check(threw, 'PitchDetector throws on an oversized window');
// Reuse: the same detector can be called repeatedly without reallocation issues.
const d2 = det.detect(sine(330));
check(d2.voiced && Math.abs(d2.f0 - 330) / 330 < 0.01, `PitchDetector reuse 330Hz -> ${d2.f0.toFixed(1)}Hz`);

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
} else {
  console.log('\nall pYIN tests passed');
}
