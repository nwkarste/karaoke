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


def transcribe(
    path: str | Path,
    model_size: str | None = None,
    language: str | None = None,
) -> list[dict[str, Any]]:
    """Transcribe ``path`` into timestamped lyric lines.

    Args:
        path: Audio file (mp3/wav/...).
        model_size: Whisper model size (``tiny``/``base``/``small``/
            ``medium``/``large``). Defaults to ``$KARAOKE_WHISPER_MODEL`` or
            ``"medium"``.
        language: Force a language (e.g. ``"en"``). ``None`` auto-detects.

    Returns a list of ``{"start": s, "end": s, "text": str}`` (seconds).
    Raises ``ImportError`` if faster-whisper is not installed, and any
    underlying error if the transcription fails.
    """
    # Lazy import: faster-whisper is a heavy, optional dependency.
    from faster_whisper import WhisperModel

    size = model_size or os.environ.get("KARAOKE_WHISPER_MODEL", "medium")
    model = WhisperModel(size, device="cpu", compute_type="int8")
    segments, _info = model.transcribe(str(path), language=language)
    lyrics: list[dict[str, Any]] = []
    for seg in segments:
        text = seg.text.strip()
        if text:
            lyrics.append({"start": float(seg.start), "end": float(seg.end), "text": text})
    return lyrics
