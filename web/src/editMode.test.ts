// Node-runnable tests for the display<->canonical note conversions:
// `npm test` in web/.
import { displayNotesToCanonical, canonicalNotesToDisplay } from './editMode';
import { midiToName, type RefNote } from './reference';

let failures = 0;
function check(cond: boolean, msg: string): void {
  if (cond) {
    console.log(`ok   ${msg}`);
  } else {
    failures++;
    console.error(`FAIL ${msg}`);
  }
}

const A4: RefNote = { i: 0, start: 0.0, end: 0.5, f0: 440.0, midi: 69, name: 'A4' };

// Identity at transpose 0 (no allocation, same array).
const notes = [A4];
check(canonicalNotesToDisplay(notes, 0) === notes, 'display(c, 0) is identity');
check(displayNotesToCanonical(notes, 0) === notes, 'canonical(d, 0) is identity');

// A +12 shift (octave up): f0 doubles, midi +12, name updated.
const up = canonicalNotesToDisplay(notes, 12);
check(up.length === 1, 'display: length preserved');
check(up[0].midi === 81, 'display: midi +12');
check(Math.abs(up[0].f0 - 880.0) < 1e-9, 'display: f0 doubled');
check(up[0].name === midiToName(81), 'display: name follows midi');

// Round-trip is exact: display -> canonical returns to the original.
const back = displayNotesToCanonical(up, 12);
check(back[0].midi === 69 && Math.abs(back[0].f0 - 440.0) < 1e-9, 'round-trip: midi + f0');
check(back[0].name === 'A4', 'round-trip: name');
check(back[0].start === 0.0 && back[0].end === 0.5, 'round-trip: timing untouched');

// A -12 shift (octave down) in display space, then undone.
const down = canonicalNotesToDisplay(notes, -12);
check(down[0].midi === 57 && Math.abs(down[0].f0 - 220.0) < 1e-9, 'display: -12 shifts down');
const backDown = displayNotesToCanonical(down, -12);
check(
  backDown[0].midi === 69 && Math.abs(backDown[0].f0 - 440.0) < 1e-9,
  'round-trip: -12 undone',
);

// Timing and index survive the conversions.
check(up[0].i === 0 && down[0].i === 0, 'index preserved');

if (failures > 0) {
  console.error(`${failures} editMode test(s) FAILED`);
  process.exit(1);
}
console.log('\nall editMode tests passed');
