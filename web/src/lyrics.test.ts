// Node-runnable tests for the lyric-index logic: `npm test` in web/.
import type { LyricLine } from './api';
import { currentLyricIndex, markedLyricIndex } from './lyrics';

let failures = 0;
function check(cond: boolean, msg: string): void {
  if (cond) {
    console.log(`ok   ${msg}`);
  } else {
    failures++;
    console.error(`FAIL ${msg}`);
  }
}

const lines: LyricLine[] = [
  { start: 0.0, end: 2.0, text: 'one' },
  { start: 2.5, end: 4.0, text: 'two' },
  { start: 5.0, end: 7.0, text: 'three' },
];

// current: inside a line.
check(currentLyricIndex(lines, 1.0) === 0, 'current: inside line 0');
check(currentLyricIndex(lines, 3.5) === 1, 'current: inside line 1');
check(currentLyricIndex(lines, 6.0) === 2, 'current: inside line 2');

// current: half-open [start, end).
check(currentLyricIndex(lines, 0.0) === 0, 'current: at start');
check(currentLyricIndex(lines, 2.0) === -1, 'current: at end (half-open)');

// current: overlapping ranges -> the LAST (most recent) line wins.
const overlapping: LyricLine[] = [
  { start: 0.0, end: 5.0, text: 'a' },
  { start: 3.0, end: 8.0, text: 'b' },
];
check(currentLyricIndex(overlapping, 4.0) === 1, 'current: overlap -> last match');

// current: gaps and edges.
check(currentLyricIndex(lines, 2.2) === -1, 'current: in a gap');
check(currentLyricIndex(lines, 100) === -1, 'current: past the end');
check(currentLyricIndex([], 1.0) === -1, 'current: empty list');

// marked: the current line when one is active.
check(markedLyricIndex(lines, 3.5, 1) === 1, 'marked: active line');

// marked: during a gap -> the next upcoming line.
check(markedLyricIndex(lines, 2.2, -1) === 1, 'marked: gap -> next line');
check(markedLyricIndex(lines, 4.5, -1) === 2, 'marked: gap before last -> last');

// marked: nothing left -> -1.
check(markedLyricIndex(lines, 8.0, -1) === -1, 'marked: no upcoming line');
check(markedLyricIndex([], 0.0, -1) === -1, 'marked: empty list');

if (failures > 0) {
  console.error(`${failures} lyric(s) test(s) FAILED`);
  process.exit(1);
}
console.log('\nall lyrics tests passed');
