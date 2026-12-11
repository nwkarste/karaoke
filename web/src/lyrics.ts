// Pure lyric-index logic: which line is current, which to mark.
//
// Both consumers (the read-only panel's highlight + auto-scroll, and the
// amber-arrow indicator) need the same rules, so they live here rather than
// in the component.

import type { LyricLine } from './api';

/**
 * Index of the lyric line covering `pos` (-1 if none).
 *
 * Returns the LAST line whose [start, end) covers pos: auto-captions often
 * have overlapping ranges, so the most recent line (the one being sung)
 * wins — not the first match, which would lag a line behind.
 */
export function currentLyricIndex(lines: LyricLine[], pos: number): number {
  let result = -1;
  for (let i = 0; i < lines.length; i++) {
    if (pos >= lines[i].start && pos < lines[i].end) result = i;
  }
  return result;
}

/**
 * Index of the line to mark with the amber arrow: the currently active
 * line, or — during a gap (e.g. an instrumental) — the next upcoming line
 * (the first one not yet started).
 */
export function markedLyricIndex(
  lines: LyricLine[],
  pos: number,
  currentIdx: number,
): number {
  if (currentIdx >= 0) return currentIdx;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].start > pos) return i;
  }
  return -1;
}
