// Node-runnable tests for reference helpers: `npm test` in web/.
import {
  buildReference,
  demoReference,
  midiToName,
  notesToFrames,
  renumberNotes,
  snapPitch,
  transposeRef,
  type RefNote,
} from './reference';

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

// renumberNotes: assigns 0..n-1 in array order.
{
  const notes: RefNote[] = [
    { i: 9, start: 0, end: 1, f0: 261.63, midi: 60, name: 'C4' },
    { i: 4, start: 1, end: 2, f0: 329.63, midi: 64, name: 'E4' },
    { i: 1, start: 2, end: 3, f0: 392.0, midi: 67, name: 'G4' },
  ];
  const r = renumberNotes(notes);
  check(
    r[0].i === 0 && r[1].i === 1 && r[2].i === 2,
    `renumberNotes assigns 0..n-1 (${r.map((n) => n.i).join(',')})`,
  );
  check(r[0].start === 0 && r[2].end === 3, 'renumberNotes preserves note data');
}

// notesToFrames: fills f0/voice across each note span, zero elsewhere.
{
  const notes: RefNote[] = [
    { i: 0, start: 0.0, end: 1.0, f0: 261.63, midi: 60, name: 'C4' },
    { i: 1, start: 1.0, end: 2.0, f0: 329.63, midi: 64, name: 'E4' },
  ];
  const { f0, voice } = notesToFrames(notes, 0.1, 2.0);
  check(f0.length === 20, `notesToFrames frame count (${f0.length})`);
  check(f0[0] === 261.63 && f0[9] === 261.63, 'notesToFrames note 1 f0');
  check(f0[10] === 329.63 && f0[19] === 329.63, 'notesToFrames note 2 f0');
  check(voice[0] === 1 && voice[19] === 1, 'notesToFrames voice filled');
}

// buildReference: sorts, renumbers, regenerates frames; self-consistent.
{
  const notes: RefNote[] = [
    { i: 5, start: 1.0, end: 2.0, f0: 329.63, midi: 64, name: 'E4' },
    { i: 2, start: 0.0, end: 1.0, f0: 261.63, midi: 60, name: 'C4' },
  ];
  const r = buildReference('test', 44100, 2.0, 0.1, notes);
  check(
    r.notes[0].start === 0 && r.notes[1].start === 1,
    'buildReference sorts by start',
  );
  check(r.notes[0].i === 0 && r.notes[1].i === 1, 'buildReference renumbers');
  check(
    r.frames.f0.length === Math.round(2.0 / 0.1),
    `buildReference frame count (${r.frames.f0.length})`,
  );
  check(r.frames.f0[0] === 261.63, 'buildReference regenerates frames');
}

// snapPitch: octave-locked by default, free (any semitone) with shift.
{
  check(snapPitch(60, 61, false, 36, 96) === 60, 'snapPitch: small up stays (octave)');
  check(snapPitch(60, 66, false, 36, 96) === 72, 'snapPitch: half octave up -> +12');
  check(snapPitch(60, 59, false, 36, 96) === 60, 'snapPitch: small down stays (octave)');
  check(snapPitch(60, 54, false, 36, 96) === 48, 'snapPitch: half octave down -> -12');
  check(snapPitch(60, 70, false, 36, 96) === 72, 'snapPitch: ~octave up -> +12');
  check(snapPitch(60, 61, true, 36, 96) === 61, 'snapPitch: free -> nearest semitone');
  check(snapPitch(60, 61.4, true, 36, 96) === 61, 'snapPitch: free rounds');
  check(snapPitch(60, 61.6, true, 36, 96) === 62, 'snapPitch: free rounds up');
  check(snapPitch(60, 200, false, 36, 96) === 96, 'snapPitch: clamped high');
  check(snapPitch(60, -100, false, 36, 96) === 36, 'snapPitch: clamped low');
}

if (failures > 0) {
  // Throwing makes the runner (tsx) exit non-zero without needing Node types.
  throw new Error(`${failures} reference test(s) failed`);
}
console.log('\nall reference tests passed');
