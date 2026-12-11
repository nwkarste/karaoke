"""Tests for the faster-whisper lyrics fallback.

faster-whisper is a heavy, optional dependency that is not installed in the
test environment, so these tests mock the ``faster_whisper`` module and verify
the shaping logic (segments -> {start, end, text}) plus the graceful fallback
in ``yt_extract._generate_lyrics``.
"""
import sys
import types

from karaoke.transcribe import transcribe
from karaoke.yt_extract import _generate_lyrics


class _Seg:
    def __init__(self, start, end, text):
        self.start = start
        self.end = end
        self.text = text


def _install_fake_faster_whisper(monkeypatch):
    """Install a fake ``faster_whisper`` module with a controllable model."""
    segments = [
        _Seg(0.0, 2.5, "  hello world  "),
        _Seg(2.5, 5.0, "second line"),
        _Seg(5.0, 6.0, "   "),  # blank -> dropped
    ]

    class _Model:
        def __init__(self, size, device=None, compute_type=None):
            self.size = size

        def transcribe(self, path, language=None):
            return iter(segments), object()

    fake = types.SimpleNamespace(WhisperModel=_Model)
    monkeypatch.setitem(sys.modules, "faster_whisper", fake)


def test_transcribe_shapes_segments(monkeypatch):
    _install_fake_faster_whisper(monkeypatch)
    lyrics = transcribe("/nonexistent.mp3")
    assert lyrics == [
        {"start": 0.0, "end": 2.5, "text": "hello world"},
        {"start": 2.5, "end": 5.0, "text": "second line"},
    ]
    # start/end are floats, text is stripped, blank segments are dropped.
    for line in lyrics:
        assert isinstance(line["start"], float)
        assert isinstance(line["end"], float)
        assert line["text"] == line["text"].strip() and line["text"] != ""


def test_transcribe_uses_env_model(monkeypatch):
    _install_fake_faster_whisper(monkeypatch)
    monkeypatch.setenv("KARAOKE_WHISPER_MODEL", "base")
    # Should not raise; the model size comes from the env var.
    assert transcribe("/nonexistent.mp3") is not None


def test_generate_lyrics_returns_lines(monkeypatch):
    _install_fake_faster_whisper(monkeypatch)
    assert _generate_lyrics("/nonexistent.mp3") is not None


def test_generate_lyrics_none_when_unavailable(monkeypatch):
    # No faster_whisper installed -> graceful None (not an exception).
    monkeypatch.setitem(sys.modules, "faster_whisper", None)
    assert _generate_lyrics("/nonexistent.mp3") is None


def test_transcribe_raises_when_missing(monkeypatch):
    # transcribe() itself surfaces the missing dependency (the caller
    # (_generate_lyrics) is what swallows it).
    monkeypatch.setitem(sys.modules, "faster_whisper", None)
    try:
        transcribe("/nonexistent.mp3")
    except ImportError:
        return
    raise AssertionError("expected ImportError when faster_whisper is missing")
