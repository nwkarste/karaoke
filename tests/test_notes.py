"""Tests for note segmentation (numpy only, no torch)."""
import numpy as np

from karaoke.notes import hz_to_midi, midi_to_name, segment_notes

HOP = 0.01  # 10 ms per frame for easy math


def _frames(hz_list, frames_per_hz=10):
    out = []
    for hz in hz_list:
        out.extend([hz] * frames_per_hz)
    return np.array(out, dtype=np.float64)


def test_two_notes_split_by_silence():
    f0 = _frames([440.0, 0.0, 880.0])
    notes = segment_notes(f0, HOP)
    assert len(notes) == 2
    assert notes[0].f0 == 440.0 and notes[0].name == "A4"
    assert notes[1].f0 == 880.0 and notes[1].name == "A5"
    assert notes[0].start == 0.0 and notes[0].end == 0.1
    assert notes[1].start == 0.2 and notes[1].end == 0.3


def test_jump_splits_note_drift_does_not():
    # 10-cent drift stays in one note; a 100-cent jump splits.
    f0 = np.concatenate([[440.0] * 10, [443.0] * 10, [466.16] * 10])
    notes = segment_notes(f0, HOP)
    assert len(notes) == 2
    assert abs(notes[0].f0 - 441.5) < 1.0  # merged 440/443 note
    assert notes[1].f0 == 466.16


def test_short_blip_merges_into_previous():
    # A 1-frame blip adjacent to a note merges into it.
    f0 = np.array([440.0] * 10 + [660.0] + [880.0] * 10)
    notes = segment_notes(f0, HOP, min_frames=3)
    assert len(notes) == 2
    assert notes[0].f0 == 440.0
    assert notes[1].f0 == 880.0


def test_short_blip_after_gap_is_dropped():
    # Regression: a short span separated by silence must NOT merge across the
    # gap (that pulled zeros into the note and crashed hz_to_midi with inf).
    f0 = np.array([440.0] * 10 + [0.0] * 5 + [660.0] * 2 + [0.0] * 5 + [880.0] * 10)
    notes = segment_notes(f0, HOP, min_frames=3)
    assert len(notes) == 2
    assert notes[0].f0 == 440.0
    assert notes[1].f0 == 880.0


def test_empty_and_all_unvoiced():
    assert segment_notes(np.array([], dtype=np.float64), HOP) == []
    assert segment_notes(np.zeros(100), HOP) == []


def test_vibrato_does_not_fragment_note():
    # Regression: 1 s of sustained A4 with 6 Hz, +/-60 cent vibrato must
    # stay a single note (previously split into ~23 fragments <= 80 ms).
    t = np.arange(100) * HOP
    f0 = 440.0 * 2 ** (60.0 * np.sin(2 * np.pi * 6.0 * t) / 1200.0)
    notes = segment_notes(f0, HOP)
    assert len(notes) == 1
    assert notes[0].end - notes[0].start > 0.9
    assert abs(notes[0].f0 - 440.0) < 5.0


def test_midi_conversion():
    assert hz_to_midi(440.0) == 69
    assert hz_to_midi(261.63) == 60  # C4
    assert midi_to_name(69) == "A4"
    assert midi_to_name(60) == "C4"
    assert midi_to_name(12) == "C0"
