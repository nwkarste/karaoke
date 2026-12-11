"""Generate timestamped lyrics from audio with faster-whisper.

A fallback for songs that don't have YouTube closed captions. Produces the
same ``{"start": s, "end": s, "text": str}`` (seconds) shape that the YouTube
auto-captions use, so the rest of the pipeline (DB, web display) is
unaware of which source produced the lyrics.
"""
from __future__ import annotations

import os
from pathlib import Path
from typing import Any

import numpy as np

# Lines Whisper emits for instrumental sections (no vocals). These are not
# real lyrics — they must not drive the lyrics-aware note gating (which would
# treat the instrumental as "sung" and skip the strict gating) nor appear in
# the lyrics display. Compared after _normalize_lyric, so "Music", "[Music]",
# "(music)" all match.
_INSTRUMENTAL_PLACEHOLDERS = {
    "music",
    "instrumental",
    "instrumentalmusic",
    "nolyrics",
}

# A single lyric line should not span more than this many seconds. Longer
# "lines" are almost always instrumental sections that Whisper hallucinates a
# lyric over (e.g. "Little Love Tonight" over a 28s intro, or "Music" over an
# instrumental break). Real lyric lines are a few seconds; even a slow ballad
# line rarely exceeds ~15s.
MAX_LYRIC_LINE_S = 15.0


def _normalize_lyric(text: str) -> str:
    """Normalize a lyric line for placeholder comparison.

    Lowercases and drops everything that is not a letter or digit, so
    "Music.", "[Music]", and "(music)" all normalize to "music".
    """
    return "".join(ch for ch in text.lower() if ch.isalnum())


def transcribe(
    path: str | Path | np.ndarray,
    model_size: str | None = None,
    language: str | None = None,
) -> list[dict[str, Any]]:
    """Transcribe ``path`` into timestamped lyric lines.

    Args:
        path: Audio file (mp3/wav/...) or an in-memory numpy array (e.g. a
            Demucs vocal stem). Both call sites transcribe the ORIGINAL mix;
            instrumental hallucinations are handled by the filters below
            (placeholder, over-long, no-alnum lines) plus the
            filter_lyrics_by_notes cross-check in the caller.
        model_size: Whisper model size (``tiny``/``base``/``small``/
            ``medium``/``large``). Defaults to ``$KARAOKE_WHISPER_MODEL`` or
            ``"medium"``.
        language: Force a language (e.g. ``"en"``, ``"ko"``). ``None`` uses
            ``$KARAOKE_WHISPER_LANGUAGE`` or defaults to ``"en"``. Auto-detect
            is unreliable for music (it has produced all-Russian transcripts
            for English songs), so a default is always applied.

    Returns a list of ``{"start": s, "end": s, "text": str}`` (seconds).
    Raises ``ImportError`` if faster-whisper is not installed, and any
    underlying error if the transcription fails.
    """
    # Lazy import: faster-whisper is a heavy, optional dependency.
    from faster_whisper import WhisperModel

    size = model_size or os.environ.get("KARAOKE_WHISPER_MODEL", "medium")
    # Default to English: Whisper's auto-detect is unreliable for music
    # (it has produced all-Russian transcripts for English songs). Override
    # with $KARAOKE_WHISPER_LANGUAGE for non-English songs.
    lang = language or os.environ.get("KARAOKE_WHISPER_LANGUAGE", "en")
    model = WhisperModel(size, device="cpu", compute_type="int8")
    audio = path if isinstance(path, np.ndarray) else str(path)
    # Uses faster-whisper's default temperature (the fallback list
    # [0.0, 0.2, ...]). This produces more complete lyrics than temperature=0
    # (which misses lines); the occasional instrumental hallucination is
    # handled by the filters below (placeholder, over-long, no-alnum).
    # word_timestamps=True lets us use the actual word start/end rather than
    # the segment's reported bounds — Whisper often pads a segment's start to
    # 0.0 (the instrumental intro), making a short line appear over-long.
    segments, _info = model.transcribe(
        audio, language=lang, word_timestamps=True
    )
    lyrics: list[dict[str, Any]] = []
    for seg in segments:
        text = seg.text.strip()
        if not text:
            continue
        normalized = _normalize_lyric(text)
        # Skip lines with no alphanumeric content (e.g. ".", "…", "!") —
        # Whisper emits these for noise.
        if not normalized:
            continue
        # Skip instrumental placeholder lines (e.g. "Music" over an intro) so
        # they don't mark instrumental passages as "sung" for gating.
        if normalized in _INSTRUMENTAL_PLACEHOLDERS:
            continue
        # Use the actual word bounds when available; Whisper often pads a
        # segment's start to 0.0 (the intro), making a short line appear
        # over-long. The word timestamps give the true start/end.
        if seg.words:
            start = min(w.start for w in seg.words)
            end = max(w.end for w in seg.words)
        else:
            start = float(seg.start)
            end = float(seg.end)
        # Skip over-long "lines" — these are instrumental sections Whisper
        # hallucinates a lyric over (a real lyric line is a few seconds).
        if end - start > MAX_LYRIC_LINE_S:
            continue
        lyrics.append({"start": start, "end": end, "text": text})
    return lyrics
