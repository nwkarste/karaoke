// Node-runnable tests for reference key transposition: `npm test` in web/.
import { demoReference, transposeRef, midiToName } from './reference';

let failures = 0;
function check(cond: boolean, msg: string): void {
  if (cond) {
    console.log(`ok   ${msg}`);
  } else {
    failures++;
    console.error(`FAIL ${msg}`);
  }
}

const base = demoReference();

// 0 semitones: returns the same reference unchanged.
{
  const r = transposeRef(base, 0);
  check(r === base, 'transpose 0 returns same reference');
}

// -12 (octave down): f0 halved, midi -12, names shifted, duration unchanged.
{
  const r = transposeRef(base, -12);
  const n0 = base.notes[0];
  const m0 = r.notes[0];
  check(
    Math.abs(m0.f0 - n0.f0 / 2) < 1e-6,
    `octave down f0 halved (${n0.f0} -> ${m0.f0.toFixed(2)})`,
  );
  check(m0.midi === n0.midi - 12, `octave down midi -12 (${n0.midi} -> ${m0.midi})`);
  check(m0.name === midiToName(n0.midi - 12), `octave down name (${n0.name} -> ${m0.name})`);
  check(r.duration === base.duration, 'duration unchanged');
  const fi = base.frames.f0.findIndex((f) => f > 0);
  check(
    Math.abs(r.frames.f0[fi] - base.frames.f0[fi] / 2) < 1e-6,
    `frames f0 halved (${base.frames.f0[fi]} -> ${r.frames.f0[fi].toFixed(2)})`,
  );
}

// +12 (octave up): f0 doubled, midi +12.
{
  const r = transposeRef(base, 12);
  const n0 = base.notes[0];
  const m0 = r.notes[0];
  check(
    Math.abs(m0.f0 - n0.f0 * 2) < 1e-6,
    `octave up f0 doubled (${n0.f0} -> ${m0.f0.toFixed(2)})`,
  );
  check(m0.midi === n0.midi + 12, `octave up midi +12 (${n0.midi} -> ${m0.midi})`);
}

if (failures > 0) {
  // Throwing makes the runner (tsx) exit non-zero without needing Node types.
  throw new Error(`${failures} reference test(s) failed`);
}
console.log('\nall reference tests passed');
