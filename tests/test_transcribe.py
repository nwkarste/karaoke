"""Tests for the faster-whisper lyrics fallback.

faster-whisper is a heavy, optional dependency that is not installed in the
test environment, so these tests mock the ``faster_whisper`` module and verify
the shaping logic (segments -> {start, end, text}) plus the graceful fallback
in ``yt_extract._generate_lyrics``.
"""
import sys
import types

from karaoke.transcribe import _normalize_lyric, transcribe
from karaoke.yt_extract import _generate_lyrics


class _Word:
    def __init__(self, start, end, word):
        self.start = start
        self.end = end
        self.word = word


class _Seg:
    def __init__(self, start, end, text):
        self.start = start
        self.end = end
        self.text = text
        # Word timestamps matching the segment's bounds (transcribe() uses
        # these to get the true start/end rather than the padded segment).
        self.words = [_Word(start, end, text)] if text.strip() else []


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

        def transcribe(self, path, language=None, temperature=None, **kw):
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


def _install_fake_faster_whisper_with_music(monkeypatch):
    """Install a fake faster_whisper with a 'Music' instrumental segment."""
    segments = [
        _Seg(0.0, 28.0, "Music"),  # instrumental placeholder -> dropped
        _Seg(28.0, 30.0, "I couldn't fall asleep"),
    ]

    class _Model:
        def __init__(self, size, device=None, compute_type=None):
            self.size = size

        def transcribe(self, path, language=None, temperature=None, **kw):
            return iter(segments), object()

    fake = types.SimpleNamespace(WhisperModel=_Model)
    monkeypatch.setitem(sys.modules, "faster_whisper", fake)


def test_transcribe_drops_instrumental_placeholder(monkeypatch):
    _install_fake_faster_whisper_with_music(monkeypatch)
    lyrics = transcribe("/nonexistent.mp3")
    # The "Music" line (over the 28s instrumental) is dropped; only the real
    # lyric remains, so the intro is NOT marked as "sung" for gating.
    assert lyrics == [
        {"start": 28.0, "end": 30.0, "text": "I couldn't fall asleep"}
    ]


def test_normalize_lyric():
    assert _normalize_lyric("Music") == "music"
    assert _normalize_lyric("[Music]") == "music"
    assert _normalize_lyric("(music)") == "music"
    assert _normalize_lyric("Music.") == "music"
    assert _normalize_lyric("  Instrumental  ") == "instrumental"
    assert _normalize_lyric("Hello World") == "helloworld"


def _install_fake_faster_whisper_with_long_line(monkeypatch):
    """Install a fake faster_whisper with an over-long instrumental line."""
    segments = [
        _Seg(0.0, 28.0, "Little Love Tonight"),  # 28s "line" -> dropped
        _Seg(28.0, 34.0, "I couldn't fall asleep"),  # 6s line -> kept
    ]

    class _Model:
        def __init__(self, size, device=None, compute_type=None):
            self.size = size

        def transcribe(self, path, language=None, temperature=None, **kw):
            return iter(segments), object()

    fake = types.SimpleNamespace(WhisperModel=_Model)
    monkeypatch.setitem(sys.modules, "faster_whisper", fake)


def test_transcribe_drops_over_long_line(monkeypatch):
    _install_fake_faster_whisper_with_long_line(monkeypatch)
    lyrics = transcribe("/nonexistent.mp3")
    # The 28s "Little Love Tonight" line is dropped (instrumental hallucination);
    # the 6s real lyric remains.
    assert lyrics == [
        {"start": 28.0, "end": 34.0, "text": "I couldn't fall asleep"}
    ]


def _install_fake_faster_whisper_with_noise(monkeypatch):
    """Install a fake faster_whisper with punctuation-only noise segments."""
    segments = [
        _Seg(0.0, 5.0, "."),  # no alphanumeric -> dropped
        _Seg(5.0, 10.0, "…"),  # no alphanumeric -> dropped
        _Seg(28.0, 34.0, "I couldn't fall asleep"),  # real lyric -> kept
    ]

    class _Model:
        def __init__(self, size, device=None, compute_type=None):
            self.size = size

        def transcribe(self, path, language=None, temperature=None, **kw):
            return iter(segments), object()

    fake = types.SimpleNamespace(WhisperModel=_Model)
    monkeypatch.setitem(sys.modules, "faster_whisper", fake)


def test_transcribe_drops_punctuation_only_lines(monkeypatch):
    _install_fake_faster_whisper_with_noise(monkeypatch)
    lyrics = transcribe("/nonexistent.mp3")
    # The "." and "…" lines (noise in the vocal stem's intro) are dropped;
    # only the real lyric remains.
    assert lyrics == [
        {"start": 28.0, "end": 34.0, "text": "I couldn't fall asleep"}
    ]




def test_transcribe_reuses_whisper_model(monkeypatch):
    constructions = []

    class _CountingModel:
        def __init__(self, size, device=None, compute_type=None):
            constructions.append((size, device, compute_type))

        def transcribe(self, path, language=None, temperature=None, **kw):
            return iter([_Seg(0.0, 2.0, "hello")]), object()

    monkeypatch.setitem(
        sys.modules, "faster_whisper", types.SimpleNamespace(WhisperModel=_CountingModel)
    )
    assert transcribe("/nonexistent.mp3") == [{"start": 0.0, "end": 2.0, "text": "hello"}]
    assert transcribe("/nonexistent.mp3") == [{"start": 0.0, "end": 2.0, "text": "hello"}]
    # Second call must reuse the cached model, not reload weights.
    assert constructions == [("medium", "cpu", "int8")]
