"""Tests for reference JSON round-trip (numpy only, no torch)."""
import json

import numpy as np
import pytest

from karaoke.refio import Note, Reference


def make_ref() -> Reference:
    return Reference(
        source="test.wav",
        sample_rate=44100,
        f0=np.array([0.0, 440.0, 440.5, 0.0], dtype=np.float64),
        voice=np.array([0.0, 0.9, 0.85, 0.0], dtype=np.float64),
        hop=0.01279,
        notes=[
            Note(start=0.01279, end=0.03837, f0=440.25, midi=69, name="A4"),
            Note(start=0.15, end=0.30, f0=523.25, midi=72, name="C5"),
        ],
    )


def test_round_trip(tmp_path):
    p = tmp_path / "t.ref.json"
    ref = make_ref()
    ref.save(p)
    loaded = Reference.load(p)
    assert loaded.source == "test.wav"
    assert loaded.sample_rate == 44100
    assert np.allclose(loaded.f0, ref.f0, atol=1e-3)
    assert np.allclose(loaded.voice, ref.voice, atol=1e-3)
    assert abs(loaded.hop - ref.hop) < 1e-6
    assert len(loaded.notes) == 2
    assert loaded.notes[0].name == "A4"
    assert loaded.notes[0].midi == 69
    assert loaded.notes[1].f0 == 523.25
    assert abs(loaded.duration - ref.duration) < 1e-3


def test_load_missing_file_raises(tmp_path):
    with pytest.raises(ValueError):
        Reference.load(tmp_path / "nope.ref.json")


def test_load_bad_version(tmp_path):
    p = tmp_path / "bad.ref.json"
    p.write_text('{"version": 99}')
    with pytest.raises(ValueError):
        Reference.load(p)


def test_load_rejects_frame_length_mismatch(tmp_path):
    p = tmp_path / "bad.json"
    p.write_text(json.dumps({
        "version": 1,
        "source": "x",
        "sampleRate": 44100,
        "frames": {"hop": 0.01, "f0": [440.0], "voice": [0.9, 0.8]},
        "notes": [],
        "duration": 0.01,
    }))
    with pytest.raises(ValueError, match="length mismatch"):
        Reference.load(p)


def test_load_rejects_bad_note(tmp_path):
    p = tmp_path / "bad.json"
    p.write_text(json.dumps({
        "version": 1,
        "source": "x",
        "sampleRate": 44100,
        "frames": {"hop": 0.01, "f0": [440.0], "voice": [0.9]},
        "notes": [{"start": 1.0, "end": 0.5, "f0": 440.0, "midi": 69, "name": "A4"}],
        "duration": 0.01,
    }))
    with pytest.raises(ValueError, match="bad note"):
        Reference.load(p)


def test_load_rejects_bad_hop(tmp_path):
    p = tmp_path / "bad.json"
    p.write_text(json.dumps({
        "version": 1,
        "source": "x",
        "sampleRate": 44100,
        "frames": {"hop": 0, "f0": [440.0], "voice": [0.9]},
        "notes": [],
        "duration": 0.0,
    }))
    with pytest.raises(ValueError, match="frames.hop"):
        Reference.load(p)
