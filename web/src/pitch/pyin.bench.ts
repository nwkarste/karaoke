// Benchmark: PitchDetector (reused buffers) vs the functional detectPitch.
//
// Run: npm run bench  (in web/)
//
// Measures the mic hot path (one 2048-sample frame per iteration, as the
// worklet delivers them) on both paths. The bench is a regression gate, not
// a performance lab: it exits non-zero if the reused-detector path is
// meaningfully *slower* than the one-shot path (it should be strictly
// faster), and reports the static per-call allocation size — the functional
// path re-creates these arrays every call, the detector reuses them.
import { performance } from 'node:perf_hooks';
import { detectPitch, PitchDetector, DEFAULT_PITCH } from './pyin';

const fs = 48000;
const frame = DEFAULT_PITCH.frameSize;
const p = { sampleRate: fs, ...DEFAULT_PITCH };

// A realistic 440Hz signal (the same kind of input the mic feeds the detector).
function signal(): Float32Array {
  const x = new Float32Array(frame);
  for (let i = 0; i < frame; i++) {
    x[i] =
      0.8 * Math.sin((2 * Math.PI * 440 * i) / fs) +
      0.3 * Math.sin((2 * Math.PI * 880 * i) / fs) +
      0.15 * Math.sin((2 * Math.PI * 1320 * i) / fs);
  }
  return x;
}

const ITERATIONS = 2000;
const RUNS = 5; // best-of-N, to reduce noise on shared machines

function timeit(fn: () => void): number {
  const t0 = performance.now();
  for (let i = 0; i < ITERATIONS; i++) fn();
  return (performance.now() - t0) / ITERATIONS; // ms per call
}

// Static per-call allocation, in bytes (per detect() call, functional path).
// x2/e/nsdf/re/im are each frameSize-ish; keyMaxima and small views trail.
const FUNCTIONAL_BYTES_PER_CALL =
  frame * 4 * 5 + (frame + 1) * 4 + 16 * 4; // x2,e,nsdf,re,im + views (approx)

const det = new PitchDetector(p);
const x = signal();
detectPitch(x, p); // warmup both paths
det.detect(x);

let functionalBest = Infinity;
let detectorBest = Infinity;
for (let run = 0; run < RUNS; run++) {
  functionalBest = Math.min(functionalBest, timeit(() => detectPitch(x, p)));
  detectorBest = Math.min(detectorBest, timeit(() => det.detect(x)));
}

const speedup = ((functionalBest - detectorBest) / functionalBest) * 100;

console.log(`PitchDetector bench — best of ${RUNS} runs x ${ITERATIONS} iterations/frame`);
console.log(`  functional detectPitch : ${functionalBest.toFixed(4)} ms/call (~${FUNCTIONAL_BYTES_PER_CALL} B allocated per call)`);
console.log(`  PitchDetector          : ${detectorBest.toFixed(4)} ms/call (0 B allocated per call; buffers reused) (${speedup.toFixed(1)}% faster)`);

// Regression gate: reused detector must not be materially slower than the
// one-shot path (it should be faster simply by not allocating).
const TOL = 0.05;
if (detectorBest > functionalBest * (1 + TOL)) {
  console.error(
    `\nFAIL: PitchDetector is ${((detectorBest / functionalBest - 1) * 100).toFixed(1)}% slower than detectPitch`,
  );
  process.exit(1);
}
console.log('\nbench ok — PitchDetector is not slower than detectPitch');
