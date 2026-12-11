// Lyrics highlight: which line is current / marked, plus the auto-scroll.
import { useLayoutEffect, useMemo, type RefObject } from 'react';
import type { LyricLine } from '../api';
import { currentLyricIndex, markedLyricIndex } from '../lyrics';

/**
 * The highlight state for a lyrics panel: the index of the current line
 * (covering pos; the last match wins on overlapping auto-captions) and the
 * index to mark with the amber arrow (current line, or the next upcoming
 * line during a gap). Also auto-scrolls the container so the previous line
 * is pinned to the top, putting the current line in a natural reading
 * position (second row) with upcoming lines below.
 */
export function useLyricsHighlight(
  lines: LyricLine[],
  pos: number,
  containerRef: RefObject<HTMLDivElement | null>,
): { currentLyricIdx: number; markedLyricIdx: number } {
  const currentLyricIdx = useMemo(
    () => currentLyricIndex(lines, pos),
    [lines, pos],
  );
  const markedLyricIdx = useMemo(
    () => markedLyricIndex(lines, pos, currentLyricIdx),
    [lines, pos, currentLyricIdx],
  );

  // Only when the current line changes, and only the panel scrolls — not the
  // page.
  useLayoutEffect(() => {
    if (currentLyricIdx < 0) return;
    const container = containerRef.current;
    if (!container) return;
    const pinIdx = Math.max(0, currentLyricIdx - 1);
    const el = container.children[pinIdx] as HTMLElement | undefined;
    if (!el) return;
    const containerTop = container.getBoundingClientRect().top;
    const elTop = el.getBoundingClientRect().top;
    container.scrollTop += elTop - containerTop;
  }, [currentLyricIdx, containerRef]);

  return { currentLyricIdx, markedLyricIdx };
}
