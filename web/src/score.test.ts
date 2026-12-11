// Node-runnable tests for the final score: `npm test` in web/.
import type { PitchPoint } from './live';
import { hzToMidi, midiToName, type Reference } from './reference';
import { computeScore, DEFAULT_SCORE, scoreToStars } from './score';

let failures = 0;
function check(cond: boolean, msg: string): void {
  if (cond) {
    console.log(`ok   ${msg}`);
  } else {
    failures++;
    console.error(`FAIL ${msg}`);
  }
}

const C4 = 261.63;
const E4 = 329.63;
const G4 = 392.0;
const A4 = 440.0;

// scoreToStars: noraebang-style 0-5 star rating (forgiving thresholds).
check(scoreToStars(100) === 5, 'stars: 100 -> 5');
check(scoreToStars(85) === 5, 'stars: 85 -> 5');
check(scoreToStars(84) === 4, 'stars: 84 -> 4');
check(scoreToStars(72) === 4, 'stars: 72 -> 4');
check(scoreToStars(71) === 3, 'stars: 71 -> 3');
check(scoreToStars(58) === 3, 'stars: 58 -> 3');
check(scoreToStars(57) === 2, 'stars: 57 -> 2');
check(scoreToStars(40) === 2, 'stars: 40 -> 2');
check(scoreToStars(39) === 1, 'stars: 39 -> 1');
check(scoreToStars(22) === 1, 'stars: 22 -> 1');
check(scoreToStars(21) === 0, 'stars: 21 -> 0');
check(scoreToStars(0) === 0, 'stars: 0 -> 0');

/** Build a minimal reference from a list of [start, end, f0] notes. */
function makeRef(notes: Array<[number, number, number]>): Reference {
  const hop = 0.01;
  const duration = notes.length ? notes[notes.length - 1][1] : 1;
  const n = Math.ceil(duration / hop);
  const f0 = new Array<number>(n).fill(0);
  const voice = new Array<number>(n).fill(0);
  const refNotes = notes.map(([start, end, freq], i) => {
    const a = Math.round(start / hop);
    const b = Math.min(n, Math.round(end / hop));
    for (let t = a; t < b; t++) {
      f0[t] = freq;
      voice[t] = 1;
    }
    const midi = hzToMidi(freq);
    return { i, start, end, f0: freq, midi, name: midiToName(midi) };
  });
  return {
    version: 1,
    source: 'test',
    sampleRate: 48000,
    frames: { hop, f0, voice },
    notes: refNotes,
    duration,
  };
}

/** Dense sorted pitch points over several [t0, t1] spans at a given f0. */
function points(
  spans: Array<[number, number, number]>,
  step = 0.02,
): PitchPoint[] {
  const pts: PitchPoint[] = [];
  for (const [t0, t1, f0] of spans) {
    for (let t = t0; t < t1; t += step) pts.push({ t, f0 });
  }
  pts.sort((a, b) => a.t - b.t);
  return pts;
}

// A: perfect — right pitch on every note, full coverage.
{
  const ref = makeRef([
    [0, 1, C4],
    [1, 2, E4],
  ]);
  const s = computeScore(ref, points([[0, 1, C4], [1, 2, E4]]));
  check(s.coverage > 95, `A coverage high (got ${s.coverage.toFixed(0)})`);
  check(s.accuracy > 95, `A accuracy high (got ${s.accuracy.toFixed(0)})`);
  check(s.overall > 95, `A overall high (got ${s.overall.toFixed(0)})`);
  check(s.notesSung === 2, `A both notes sung (got ${s.notesSung})`);
}

// B: no input at all -> everything zero.
{
  const ref = makeRef([
    [0, 1, C4],
    [1, 2, E4],
  ]);
  const s = computeScore(ref, []);
  check(s.coverage === 0 && s.accuracy === 0 && s.overall === 0, 'B no input -> 0/0/0');
}

// C: right pitch but only the first note is sung (second missed).
{
  const ref = makeRef([
    [0, 1, C4],
    [1, 2, E4],
  ]);
  const s = computeScore(ref, points([[0, 1, C4]]));
  check(s.coverage > 40 && s.coverage < 60, `C ~half coverage (got ${s.coverage.toFixed(0)})`);
  check(s.accuracy > 95, `C pitch accurate where sung (got ${s.accuracy.toFixed(0)})`);
  check(s.notesSung === 1, `C one note sung (got ${s.notesSung})`);
}

// D: full coverage but the pitch is way off -> high timing, low pitch.
{
  const ref = makeRef([
    [0, 1, C4],
    [1, 2, E4],
  ]);
  const s = computeScore(ref, points([[0, 2, A4]]));
  check(s.coverage > 95, `D coverage high (got ${s.coverage.toFixed(0)})`);
  check(s.accuracy < 20, `D accuracy low (got ${s.accuracy.toFixed(0)})`);
  check(s.overall < s.coverage, `D overall dragged down by pitch (${s.overall.toFixed(0)} < ${s.coverage.toFixed(0)})`);
}

// E: only a third of the song sung, correct pitch -> timing ~33, pitch ~100.
{
  const ref = makeRef([
    [0, 1, C4],
    [1, 2, E4],
    [2, 3, G4],
  ]);
  const s = computeScore(ref, points([[0, 1, C4]]));
  check(
    Math.abs(s.coverage - 33) < 8,
    `E coverage ~33% (got ${s.coverage.toFixed(0)})`,
  );
  check(s.accuracy > 95, `E pitch accurate (got ${s.accuracy.toFixed(0)})`);
  check(
    Math.abs(s.overall - 0.5 * s.coverage - 0.5 * s.accuracy) < 1,
    'E overall is the weighted mix',
  );
}

// E2: out-of-order points (a track seek/reload can jump the clock backwards)
//     must not stall the two-pointer sweep — coverage should still be high.
{
  const ref = makeRef([
    [0, 1, C4],
    [1, 2, E4],
  ]);
  // Points that cover both notes, but deliberately out of order: a late point
  // (t≈2) is placed first, simulating the clock jumping backwards.
  const inOrder = points([[0, 1, C4], [1, 2, E4]]);
  const shuffled: PitchPoint[] = [
    inOrder[inOrder.length - 1],
    ...inOrder.slice(0, -1),
  ];
  const s = computeScore(ref, shuffled);
  check(
    s.coverage > 95,
    `E2 out-of-order points still score coverage (got ${s.coverage.toFixed(0)})`,
  );
  check(s.notesSung === 2, `E2 both notes sung despite shuffle (got ${s.notesSung})`);
}

// F: a consistent 25-cent sharp bias -> high but not perfect pitch score.
{
  const ref = makeRef([[0, 2, C4]]);
  const sharp = C4 * Math.pow(2, 25 / 1200);
  const s = computeScore(ref, points([[0, 2, sharp]]));
  check(s.coverage > 95, `F coverage high (got ${s.coverage.toFixed(0)})`);
  check(
    Math.abs(s.avgCents - 25) < 4,
    `F mean deviation ~25c (got ${s.avgCents.toFixed(0)}c)`,
  );
  const expected = 100 - 25 * DEFAULT_SCORE.pointsPerCent;
  check(
    Math.abs(s.accuracy - expected) < 3,
    `F accuracy ~${expected} (got ${s.accuracy.toFixed(0)})`,
  );
}

// G: singing during a rest (no note there) does not inflate the score.
{
  const ref = makeRef([
    [0, 1, C4],
    [1, 2, E4],
  ]);
  // Points only in the gap... there is no gap here, so put points off-pitch
  // but on-note to confirm they are scored by pitch, plus points beyond the
  // last note (a rest) which must be ignored for coverage.
  const s = computeScore(ref, points([[0, 1, C4], [2, 3, C4]]));
  check(s.pointsScored > 0, `G scored the on-note points (got ${s.pointsScored})`);
  check(s.coverage < 60, `G trailing rest not counted as coverage (got ${s.coverage.toFixed(0)})`);
}

// H: a note sung an octave off is scored as in tune (octave-insensitive).
{
  const ref = makeRef([[0, 1, C4]]);
  const C5 = C4 * 2; // an octave above C4
  const s = computeScore(ref, points([[0, 1, C5]]));
  check(s.avgCents < 10, `H octave-off avgCents ~0 (got ${s.avgCents.toFixed(1)}c)`);
  check(s.accuracy > 95, `H octave-off note scored in tune (got ${s.accuracy.toFixed(0)})`);
  // With the feature off, the same input is scored ~1200c off.
  const strict = computeScore(ref, points([[0, 1, C5]]), {
    ...DEFAULT_SCORE,
    octaveInsensitive: false,
  });
  check(strict.avgCents > 1100, `H strict avgCents ~1200c (got ${strict.avgCents.toFixed(0)}c)`);
  check(strict.accuracy < 20, `H strict accuracy low (got ${strict.accuracy.toFixed(0)})`);
}

// I: a pitch more than an octave off (1.5 octaves) must NOT produce a
// negative avgCents — the old code returned 1200 - 1800 = -600, which pushed
// the accuracy above 100 (clamped to 100), pinning the pitch score at 100.
{
  const ref = makeRef([[0, 1, C4]]);
  const f0 = C4 * Math.pow(2, 1800 / 1200); // 1.5 octaves above C4
  const s = computeScore(ref, points([[0, 1, f0]]));
  check(s.avgCents >= 0, `I avgCents non-negative (got ${s.avgCents.toFixed(1)}c)`);
  check(
    Math.abs(s.avgCents - 600) < 8,
    `I wrapped distance ~600c (got ${s.avgCents.toFixed(0)}c)`,
  );
  check(s.accuracy < 70, `I accuracy penalized, not pinned at 100 (got ${s.accuracy.toFixed(0)})`);
}

if (failures > 0) {
  throw new Error(`${failures} score test(s) failed`);
}
console.log('\nall score tests passed');
