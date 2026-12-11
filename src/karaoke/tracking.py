"""Instrumental backing-track I/O (MP3/WAV).

Kept out of ``extract.py`` — the pipeline produces the WAV; this module only
reads it back and re-encodes it for storage.
"""
from __future__ import annotations

import logging
from pathlib import Path

log = logging.getLogger(__name__)


def encode_mp3(wav_path: Path, mp3_path: Path, kbps: int = 192) -> bool:
    """Encode a WAV to MP3 with ffmpeg (libmp3lame). Returns True on success.

    Returns False (and logs a warning) if ffmpeg is unavailable or the
    encoding fails, so the caller can fall back to storing the WAV.
    """
    import shutil
    import subprocess

    if shutil.which("ffmpeg") is None:
        log.warning("ffmpeg not found — keeping instrumental as WAV")
        return False
    try:
        res = subprocess.run(
            [
                "ffmpeg", "-y",
                "-i", str(wav_path),
                "-codec:a", "libmp3lame", "-b:a", f"{kbps}k",
                str(mp3_path),
            ],
            capture_output=True,
            text=True,
            timeout=600,
        )
        if res.returncode != 0:
            log.warning(
                "ffmpeg MP3 encoding exited %d: %s — keeping WAV",
                res.returncode, res.stderr.strip()[:200],
            )
            return False
        return mp3_path.exists() and mp3_path.stat().st_size > 0
    except (subprocess.SubprocessError, OSError) as e:
        log.warning("MP3 encoding failed: %s — keeping WAV", e)
        return False


def load_track(wav_path: str | Path) -> tuple[bytes, str] | None:
    """Read an instrumental track for storage, preferring MP3 over WAV.

    The extraction pipeline writes the instrumental as WAV (Demucs PCM
    output). WAV is ~10x larger than MP3 and the playlist can grow, so we
    re-encode to MP3 (192 kbps) before storing. If ffmpeg is unavailable or
    the encoding fails, the raw WAV is returned instead.

    Returns ``(bytes, format)`` where format is ``"mp3"`` or ``"wav"``, or
    ``None`` if the file does not exist. The source WAV is left in place (the
    caller owns cleanup); any temporary MP3 is removed.
    """
    wav = Path(wav_path)
    if not wav.exists():
        return None
    mp3 = wav.with_suffix(".mp3")
    if encode_mp3(wav, mp3):
        try:
            return mp3.read_bytes(), "mp3"
        finally:
            mp3.unlink(missing_ok=True)
    return wav.read_bytes(), "wav"
