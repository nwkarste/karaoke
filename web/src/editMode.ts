// Pure display<->canonical note conversions for edit mode.
//
// The pitch strip edits notes in DISPLAY space (the reference as shown,
// i.e. with the octave slider applied). The edit state (editableNotes)
// must always hold notes in the CANONICAL register, so:
//   - the display transposes them exactly once (canonical -> display),
//   - a drag at transpose != 0 is converted back before storage
//     (display -> canonical) — otherwise the shift would be applied twice
//     and notes would jump off the screen,
//   - saving writes the canonical notes, so the slider never bakes into
//     the saved file.

import { midiToName, type RefNote } from './reference';

/** Display -> canonical: undo a `transpose`-semitone shift. */
export function displayNotesToCanonical(
  notes: RefNote[],
  transpose: number,
): RefNote[] {
  if (transpose === 0) return notes;
  const factor = Math.pow(2, transpose / 12);
  return notes.map((n) => {
    const midi = n.midi - transpose;
    return { ...n, f0: n.f0 / factor, midi, name: midiToName(midi) };
  });
}

/** Canonical -> display: apply a `transpose`-semitone shift (notes only). */
export function canonicalNotesToDisplay(
  notes: RefNote[],
  transpose: number,
): RefNote[] {
  if (transpose === 0) return notes;
  const factor = Math.pow(2, transpose / 12);
  return notes.map((n) => {
    const midi = n.midi + transpose;
    return { ...n, f0: n.f0 * factor, midi, name: midiToName(midi) };
  });
}
