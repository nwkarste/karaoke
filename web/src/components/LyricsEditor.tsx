// The edit-mode lyrics editor: bulk time-shift tools, find/replace, per-line
// start/end/text inputs, select-all/checkboxes, add-line. Pure props (state
// lives in useEditMode), memoized so the per-frame App re-renders
// (pos/score) don't re-render it.
import { memo } from 'react';
import type { LyricLine } from '../api';

interface Props {
  lines: LyricLine[];
  currentLyricIdx: number;
  selectedLyrics: number[];
  onSelectLyrics: (indices: number[]) => void;
  lyricShift: number;
  onLyricShiftChange: (seconds: number) => void;
  onShiftSelected: (delta: number) => void;
  lyricFind: string;
  onLyricFindChange: (text: string) => void;
  lyricReplace: string;
  onLyricReplaceChange: (text: string) => void;
  onReplaceAll: (find: string, replace: string) => void;
  onLineChange: (i: number, key: 'start' | 'end' | 'text', value: number | string) => void;
  onDeleteLine: (i: number) => void;
  onAddLine: () => void;
}

export const LyricsEditor = memo(function LyricsEditor({
  lines,
  currentLyricIdx,
  selectedLyrics,
  onSelectLyrics,
  lyricShift,
  onLyricShiftChange,
  onShiftSelected,
  lyricFind,
  onLyricFindChange,
  lyricReplace,
  onLyricReplaceChange,
  onReplaceAll,
  onLineChange,
  onDeleteLine,
  onAddLine,
}: Props) {
  return (
    <div className="lyrics-edit">
      <div className="lyrics-edit-tools">
        <button
          className="lyrics-edit-tool"
          onClick={() => onSelectLyrics(lines.map((_, i) => i))}
        >
          Select all
        </button>
        <button
          className="lyrics-edit-tool"
          onClick={() => onSelectLyrics([])}
        >
          Clear
        </button>
        <span className="lyrics-edit-tools-label">
          Shift {selectedLyrics.length} selected by
        </span>
        <input
          className="lyrics-edit-shift"
          type="number"
          step="0.1"
          value={lyricShift}
          onChange={(e) => onLyricShiftChange(parseFloat(e.target.value) || 0)}
        />
        <button
          className="lyrics-edit-apply"
          onClick={() => onShiftSelected(lyricShift)}
          disabled={selectedLyrics.length === 0}
        >
          Shift
        </button>
        <span className="lyrics-edit-tools-label">Find/replace:</span>
        <input
          className="lyrics-edit-find"
          type="text"
          placeholder="find…"
          value={lyricFind}
          onChange={(e) => onLyricFindChange(e.target.value)}
        />
        <input
          className="lyrics-edit-replace"
          type="text"
          placeholder="replace with…"
          value={lyricReplace}
          onChange={(e) => onLyricReplaceChange(e.target.value)}
        />
        <button
          className="lyrics-edit-apply"
          onClick={() => onReplaceAll(lyricFind, lyricReplace)}
          disabled={!lyricFind}
        >
          Replace all
        </button>
      </div>
      {lines.map((line, i) => (
        <div
          key={i}
          className={
            'lyrics-edit-row' +
            (i === currentLyricIdx ? ' current' : '') +
            (i < currentLyricIdx ? ' past' : '') +
            (selectedLyrics.includes(i) ? ' selected' : '')
          }
        >
          <input
            type="checkbox"
            className="lyrics-edit-check"
            checked={selectedLyrics.includes(i)}
            onChange={() =>
              onSelectLyrics(
                selectedLyrics.includes(i)
                  ? selectedLyrics.filter((j) => j !== i)
                  : [...selectedLyrics, i],
              )
            }
          />
          <input
            className="lyrics-edit-time"
            type="number"
            step="0.1"
            min="0"
            value={line.start}
            onChange={(e) =>
              onLineChange(i, 'start', parseFloat(e.target.value) || 0)
            }
          />
          <input
            className="lyrics-edit-time"
            type="number"
            step="0.1"
            min="0"
            value={line.end}
            onChange={(e) =>
              onLineChange(i, 'end', parseFloat(e.target.value) || 0)
            }
          />
          <input
            className="lyrics-edit-text"
            type="text"
            value={line.text}
            placeholder="lyric text…"
            onChange={(e) => onLineChange(i, 'text', e.target.value)}
          />
          <button
            className="lyrics-edit-findbtn"
            onClick={() => onLyricFindChange(line.text)}
            title="Copy this line's text to Find"
          >
            🔍
          </button>
          <button
            className="lyrics-edit-del"
            onClick={() => onDeleteLine(i)}
            title="Delete line"
          >
            🗑
          </button>
        </div>
      ))}
      <button className="lyrics-edit-add" onClick={onAddLine}>
        + Add line
      </button>
    </div>
  );
});
