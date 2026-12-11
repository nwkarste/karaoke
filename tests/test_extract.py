"""Tests for karaoke.extract.load_track (MP3 preference with WAV fallback)."""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import soundfile as sf

from karaoke.extract import load_track

# `karaoke.extract` is shadowed by the `extract()` function in __init__, so
# grab the real module from sys.modules to patch _encode_mp3 on it.
extract_mod = sys.modules["karaoke.extract"]


def _make_wav(path: Path) -> None:
    """Write a small 1-second stereo WAV file."""
    sr = 44100
    t = np.arange(sr) / sr
    stereo = np.stack(
        [np.sin(2 * np.pi * 440 * t), np.sin(2 * np.pi * 220 * t)], axis=1
    )
    sf.write(str(path), stereo, sr)


def test_load_track_missing_file():
    assert load_track("/nonexistent/file.wav") is None


def test_load_track_prefers_mp3(monkeypatch, tmp_path):
    """With a working encoder, load_track returns MP3 bytes and cleans up."""
    wav = tmp_path / "test.wav"
    _make_wav(wav)

    def fake_encode(wav_path: Path, mp3_path: Path, kbps: int = 192) -> bool:
        # Fake encoding: just copy the bytes to the MP3 path.
        mp3_path.write_bytes(wav_path.read_bytes())
        return True

    monkeypatch.setattr(extract_mod, "_encode_mp3", fake_encode)
    result = load_track(wav)
    assert result is not None
    data, fmt = result
    assert fmt == "mp3"
    assert len(data) > 0
    # The temp MP3 must be cleaned up; the source WAV is left for the caller.
    assert not (tmp_path / "test.mp3").exists()
    assert wav.exists()


def test_load_track_falls_back_to_wav(monkeypatch, tmp_path):
    """Without a working encoder, load_track returns the raw WAV bytes."""
    wav = tmp_path / "test.wav"
    _make_wav(wav)
    monkeypatch.setattr(extract_mod, "_encode_mp3", lambda *a, **k: False)
    result = load_track(wav)
    assert result is not None
    data, fmt = result
    assert fmt == "wav"
    assert len(data) > 0
    # The source WAV is left in place (the caller owns cleanup).
    assert wav.exists()
