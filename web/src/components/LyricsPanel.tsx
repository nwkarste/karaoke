// The read-only lyrics panel: current/past/indicator highlighting + the
// auto-scroll container ref (owned by useLyricsHighlight in App). Pure props,
// memoized so the per-frame App re-renders (pos/score) don't re-render the
// whole panel — only when the highlight indices change.
import { memo, type RefObject } from 'react';
import type { LyricLine } from '../api';

interface Props {
  lines: LyricLine[];
  currentLyricIdx: number;
  markedLyricIdx: number;
  containerRef: RefObject<HTMLDivElement | null>;
}

export const LyricsPanel = memo(function LyricsPanel({
  lines,
  currentLyricIdx,
  markedLyricIdx,
  containerRef,
}: Props) {
  if (lines.length === 0) return null;
  return (
    <div className="lyrics" ref={containerRef}>
      {lines.map((line, i) => (
        <div
          key={i}
          className={
            'lyrics-line' +
            (i === currentLyricIdx ? ' current' : '') +
            (i < currentLyricIdx ? ' past' : '') +
            (i === markedLyricIdx ? ' indicator' : '')
          }
        >
          {line.text}
        </div>
      ))}
    </div>
  );
});
