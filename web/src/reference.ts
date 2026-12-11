// The reference.json contract (produced by the Python extractor).

export interface RefNote {
  i: number;
  start: number;
  end: number;
  f0: number;
  midi: number;
  name: string;
}

export interface RefFrames {
  hop: number;
  f0: number[];
  voice: number[];
}

export interface Reference {
  version: number;
  source: string;
  sampleRate: number;
  frames: RefFrames;
  notes: RefNote[];
  duration: number;
}

export class ReferenceError extends Error {}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function midiToName(midi: number): string {
  return NOTE_NAMES[((midi % 12) + 12) % 12] + String(Math.floor(midi / 12) - 1);
}

export function hzToMidiFloat(hz: number): number {
  return 69 + 12 * Math.log2(hz / 440);
}

export function hzToMidi(hz: number): number {
  return Math.round(hzToMidiFloat(hz));
}

export function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/**
 * Snap a target pitch (midi, may be fractional) to a note. `free` snaps to the
 * nearest semitone; otherwise it snaps to whole octaves from `origMidi`.
 * Clamped to [lo, hi].
 */
export function snapPitch(
  origMidi: number,
  targetMidi: number,
  free: boolean,
  lo: number,
  hi: number,
): number {
  let midi: number;
  if (free) {
    midi = Math.round(targetMidi);
  } else {
    const oct = targetMidi - origMidi;
    const steps = oct >= 0 ? Math.round(oct / 12) : -Math.round(-oct / 12);
    midi = origMidi + steps * 12;
  }
  return Math.max(lo, Math.min(hi, midi));
}

/** Parse + validate an untrusted reference.json payload. */
export function validateReference(d: unknown): Reference {
  if (typeof d !== 'object' || d === null) throw new ReferenceError('not an object');
  const o = d as Record<string, unknown>;
  if (o.version !== 1) throw new ReferenceError(`unsupported version: ${String(o.version)}`);

  const frames = o.frames as Record<string, unknown> | undefined;
  if (typeof frames !== 'object' || frames === null) throw new ReferenceError('missing frames');
  const hop = frames.hop;
  if (typeof hop !== 'number' || !(hop > 0)) throw new ReferenceError('bad frames.hop');
  const f0 = frames.f0;
  const voice = frames.voice;
  if (!Array.isArray(f0) || !Array.isArray(voice) || f0.length !== voice.length) {
    throw new ReferenceError('frames.f0 / frames.voice length mismatch');
  }

  const notes = o.notes;
  if (!Array.isArray(notes)) throw new ReferenceError('missing notes');
  for (const n of notes as RefNote[]) {
    if (
      typeof n.start !== 'number' ||
      typeof n.end !== 'number' ||
      n.end <= n.start ||
      typeof n.f0 !== 'number' ||
      !(n.f0 > 0)
    ) {
      throw new ReferenceError(`bad note ${n.i ?? '?'}`);
    }
  }

  const duration = o.duration;
  if (typeof duration !== 'number' || !(duration > 0)) throw new ReferenceError('bad duration');

  return {
    version: 1,
    source: typeof o.source === 'string' ? o.source : 'unknown',
    sampleRate: typeof o.sampleRate === 'number' ? o.sampleRate : 44100,
    frames: { hop, f0: f0 as number[], voice: voice as number[] },
    notes: (notes as RefNote[]).slice().sort((a, b) => a.start - b.start),
    duration,
  };
}

export async function loadReferenceFile(file: File): Promise<Reference> {
  const text = await file.text();
  let d: unknown;
  try {
    d = JSON.parse(text);
  } catch {
    throw new ReferenceError('not valid JSON');
  }
  return validateReference(d);
}

/**
 * Return a new reference with every pitch shifted by `semis` semitones.
 * Used to match a singer's key to the original recording (e.g. -12 to sing
 * an octave below the artist). Duration and timing are unchanged.
 */
export function transposeRef(ref: Reference, semis: number): Reference {
  if (semis === 0) return ref;
  const factor = Math.pow(2, semis / 12);
  const notes = ref.notes.map((n) => {
    const midi = n.midi + semis;
    return { ...n, f0: n.f0 * factor, midi, name: midiToName(midi) };
  });
  const f0 = ref.frames.f0.map((f) => (f > 0 ? f * factor : 0));
  return { ...ref, notes, frames: { ...ref.frames, f0 } };
}

/** Reassign each note's index to 0..n-1 (in array order). */
export function renumberNotes(notes: RefNote[]): RefNote[] {
  return notes.map((n, i) => ({ ...n, i }));
}

/**
 * Regenerate the per-frame f0/voice tracks from a list of notes (flat per
 * note). Used after editing so the reference stays self-consistent.
 */
export function notesToFrames(
  notes: RefNote[],
  hop: number,
  duration: number,
): { f0: number[]; voice: number[] } {
  const n = Math.max(1, Math.round(duration / hop));
  const f0 = new Array<number>(n).fill(0);
  const voice = new Array<number>(n).fill(0);
  for (const note of notes) {
    const a = Math.max(0, Math.round(note.start / hop));
    const b = Math.min(n, Math.round(note.end / hop));
    for (let i = a; i < b; i++) {
      f0[i] = note.f0;
      voice[i] = 1;
    }
  }
  return { f0, voice };
}

/**
 * Build a complete Reference from a list of notes plus container metadata.
 * Notes are sorted by start, renumbered, and the frames are regenerated from
 * them, so the result is self-consistent.
 */
export function buildReference(
  source: string,
  sampleRate: number,
  duration: number,
  hop: number,
  notes: RefNote[],
): Reference {
  const sorted = notes.slice().sort((a, b) => a.start - b.start);
  const frames = notesToFrames(sorted, hop, duration);
  return {
    version: 1,
    source,
    sampleRate,
    frames: { hop, f0: frames.f0, voice: frames.voice },
    notes: renumberNotes(sorted),
    duration,
  };
}

/** The note sounding at time t (notes are sorted, non-overlapping). */
export function noteAt(ref: Reference, t: number): RefNote | null {
  const notes = ref.notes;
  let lo = 0;
  let hi = notes.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const n = notes[mid];
    if (n.end <= t) lo = mid + 1;
    else if (n.start > t) hi = mid - 1;
    else return n;
  }
  return null;
}

/** A small built-in phrase so the app is usable without a reference file. */
export function demoReference(): Reference {
  const spec: Array<[number, number, number]> = [
    [261.63, 0.0, 2.0], // C4
    [329.63, 2.2, 3.2], // E4
    [392.0, 3.4, 4.4], // G4
    [329.63, 4.6, 5.6], // E4
    [261.63, 5.8, 8.0], // C4 held
  ];
  const hop = 0.01;
  const duration = 8.0;
  const n = Math.round(duration / hop);
  const f0 = new Array<number>(n).fill(0);
  const voice = new Array<number>(n).fill(0);
  const notes: RefNote[] = spec.map(([freq, start, end], i) => {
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
    source: 'demo',
    sampleRate: 48000,
    frames: { hop, f0, voice },
    notes,
    duration,
  };
}
