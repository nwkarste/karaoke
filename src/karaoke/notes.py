"""Note segmentation from a per-frame f0 track."""
from __future__ import annotations

import numpy as np

from .refio import Note

NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]


def hz_to_midi(hz: float) -> int:
    if hz <= 0:
        raise ValueError(f"non-positive frequency: {hz}")
    return int(round(69 + 12 * np.log2(hz / 440.0)))


def midi_to_name(midi: int) -> str:
    return f"{NOTE_NAMES[midi % 12]}{midi // 12 - 1}"


def _find_spans(f0: np.ndarray, cents_threshold: float) -> list[tuple[int, int]]:
    """Split voiced frames into note spans.

    A note continues while its frames stay within `cents_threshold` of the
    note's running median; a voiced gap (f0 == 0) always ends a note.
    """
    spans: list[tuple[int, int]] = []
    start: int | None = None
    cur: list[float] = []
    for t in range(len(f0)):
        if f0[t] > 0:
            if start is None:
                start = t
                cur = [f0[t]]
            else:
                cur.append(f0[t])
                ref = float(np.median(cur))
                if abs(1200.0 * np.log2(f0[t] / ref)) > cents_threshold:
                    spans.append((start, t))
                    start = t
                    cur = [f0[t]]
        elif start is not None:
            spans.append((start, t))
            start = None
            cur = []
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


def _to_note(s: int, e: int, f0: np.ndarray, hop: float) -> Note:
    med = float(np.median(f0[s:e]))
    midi = hz_to_midi(med)
    return Note(start=s * hop, end=e * hop, f0=med, midi=midi, name=midi_to_name(midi))


def segment_notes(
    f0: np.ndarray,
    hop: float,
    cents_threshold: float = 25.0,
    min_frames: int = 3,
) -> list[Note]:
    """Group a per-frame f0 track into melody notes.

    Args:
        f0: Hz per frame; 0 = unvoiced.
        hop: seconds per frame.
        cents_threshold: max deviation (cents) from a note's running median
            before a new note starts.
        min_frames: shorter spans are merged into the previous note.
    """
    spans = _find_spans(f0, cents_threshold)
    spans = _merge_short_spans(spans, min_frames)
    return [_to_note(s, e, f0, hop) for s, e in spans]
