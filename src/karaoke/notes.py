"""Note segmentation from a per-frame f0 track."""
from __future__ import annotations

from collections import deque
from collections.abc import Iterator

import numpy as np
from numpy.lib.stride_tricks import sliding_window_view

from .refio import Note

NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]

# Recent-context window for the split decision (frames). ~250 ms at the
# default 10 ms hop — long enough to track a sustained note, short enough
# to stay O(1) per frame (the track is already median-smoothed, so a
# sustained note's recent median is its pitch).
SPAN_WINDOW = 25


def hz_to_midi(hz: float) -> int:
    if hz <= 0:
        raise ValueError(f"non-positive frequency: {hz}")
    return int(round(69 + 12 * np.log2(hz / 440.0)))


def midi_to_name(midi: int) -> str:
    return f"{NOTE_NAMES[midi % 12]}{midi // 12 - 1}"


def _find_spans(f0: np.ndarray, cents_threshold: float) -> list[tuple[int, int]]:
    """Split voiced frames into note spans.

    A note continues while its frames stay within `cents_threshold` of the
    median of the last `SPAN_WINDOW` frames (a bounded recent context —
    equivalent to the whole-span median for a sustained note, but O(1) per
    frame instead of O(k) with a growing list); a voiced gap (f0 == 0)
    always ends a note.
    """
    spans: list[tuple[int, int]] = []
    start: int | None = None
    win: deque[float] = deque()
    for t in range(len(f0)):
        if f0[t] > 0:
            win.append(float(f0[t]))
            if len(win) > SPAN_WINDOW:
                win.popleft()
            if start is not None:
                ref = float(np.median(list(win)))
                if abs(1200.0 * np.log2(f0[t] / ref)) > cents_threshold:
                    spans.append((start, t))
                    start = t
                    win.clear()
                    win.append(float(f0[t]))
            else:
                start = t
        elif start is not None:
            spans.append((start, t))
            start = None
            win.clear()
    if start is not None:
        spans.append((start, len(f0)))
    return spans


def _merge_short_spans(
    spans: list[tuple[int, int]], min_frames: int
) -> list[tuple[int, int]]:
    """Handle spans shorter than `min_frames`.

    A short span adjacent to the previous note is folded into it. A short
    span separated by an unvoiced gap is a transition artifact — dropping it
    is correct, and merging across the gap would pull zeros into the note.
    """
    out: list[tuple[int, int]] = []
    for s, e in spans:
        if out and e - s < min_frames and s == out[-1][1]:
            out[-1] = (out[-1][0], e)
        elif e - s >= min_frames:
            out.append((s, e))
    return out


def _runs(mask: np.ndarray) -> Iterator[tuple[int, int]]:
    """Yield (start, end) spans of contiguous True runs in mask."""
    start = None
    for t, v in enumerate(mask):
        if v and start is None:
            start = t
        elif not v and start is not None:
            yield start, t
            start = None
    if start is not None:
        yield start, len(mask)


def _smooth_for_segmentation(f0: np.ndarray, k: int) -> np.ndarray:
    """Median-filter f0 to remove vibrato, per voiced run.

    Only interior frames (more than k//2 away from a run boundary) are
    smoothed, with a true centered median. Boundary frames stay raw so
    note attacks/releases and track edges are not smeared into a false
    plateau (which a padded median filter would create).
    """
    out = f0.copy()
    half = k // 2
    for s, e in _runs(f0 > 0):
        run_len = e - s
        if run_len <= k:
            continue
        windows = sliding_window_view(f0[s:e], k)
        out[s + half : e - half] = np.median(windows, axis=1)
    return out


def _to_note(s: int, e: int, f0: np.ndarray, hop: float) -> Note:
    med = float(np.median(f0[s:e]))
    midi = hz_to_midi(med)
    return Note(start=s * hop, end=e * hop, f0=med, midi=midi, name=midi_to_name(midi))


def segment_notes(
    f0: np.ndarray,
    hop: float,
    cents_threshold: float = 75.0,
    min_frames: int = 3,
    smooth_frames: int = 15,
) -> list[Note]:
    """Group a per-frame f0 track into melody notes.

    The track is first median-filtered over ~`smooth_frames` (≈150 ms at the
    default 10 ms hop) so vibrato — typically 5–7 Hz and up to ~100 cents
    deep — does not fragment sustained notes. A split then requires the
    smoothed pitch to deviate beyond `cents_threshold` from the note's
    running median. Note f0 values are computed from the un-smoothed frames
    (the median is robust to vibrato). Frames near note boundaries stay raw
    (see _smooth_for_segmentation).

    Args:
        f0: Hz per frame; 0 = unvoiced.
        hop: seconds per frame.
        cents_threshold: max deviation (cents) before a new note starts.
            Vibrato peaks reach ~60–100 cents; real melodic intervals are a
            semitone (100 cents) or more. 75 sits between the two.
        min_frames: shorter spans are dropped/merged (see _merge_short_spans).
        smooth_frames: median kernel for vibrato removal before splitting.
    """
    seg = _smooth_for_segmentation(f0, smooth_frames)
    spans = _find_spans(seg, cents_threshold)
    spans = _merge_short_spans(spans, min_frames)
    return [_to_note(s, e, f0, hop) for s, e in spans]
