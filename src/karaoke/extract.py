"""Reference extraction pipeline: song -> Reference."""
from __future__ import annotations

import logging
from collections.abc import Callable
from pathlib import Path

import numpy as np

from .notes import segment_notes
from .postprocess import (
    energy_gate,
    fill_gaps,
    fix_octaves_spectral,
    gate_voicing,
    lyrics_mask,
    median_filter,
)
from .refio import Reference

log = logging.getLogger(__name__)

Progress = Callable[[str], None]


def _noop(msg: str) -> None:
    pass


def extract(
    path: str | Path,
    *,
    model: str = "full",
    voicing_threshold: float = 0.75,
    separate: bool = True,
    save_vocals: str | Path | None = None,
    save_instrumental: str | Path | None = None,
    energy_threshold_frac: float = 0.01,
    min_frames: int = 3,
    lyrics: list[dict] | None = None,
    strict_energy_frac: float = 0.05,
    strict_voicing: float = 0.95,
    on_progress: Progress = _noop,
) -> Reference:
    """Extract a pitch reference from a song file.

    Pipeline: load -> (Demucs vocal separation) -> CREPE pitch detection
    -> voicing gate / median filter / octave fix -> note segmentation.

    Args:
        path: input song (mp3/wav/flac/...).
        model: CREPE model capacity — "full" (default, most accurate),
            "large", "medium", "small" (fastest), or "tiny". Use "small" for a
            quick/rough reference; "full" tracks quiet/noisy vocal stems far
            better, which matters for karaoke scoring.
        voicing_threshold: voicing probability below which frames are
            treated as unvoiced. Raise it (e.g. 0.8) to drop more
            low-confidence / superfluous notes. Default 0.75.
        separate: run Demucs vocal separation (disable for a-cappella).
        save_vocals: if given, also write the separated vocal stem here.
        save_instrumental: if given, also write the instrumental (vocals-
            removed) backing track here — a clean karaoke backing track.
        energy_threshold_frac: energy gate — frames whose local RMS is below
            this fraction of the peak frame RMS are dropped. Raise it (e.g.
            0.02) to drop more quiet / superfluous notes.
        min_frames: minimum note length in frames; shorter spans are dropped
            or merged. Raise it (e.g. 5) to drop short blips.
        lyrics: optional list of {"start", "end", "text"} lyric lines
            (seconds). When given, frames OUTSIDE the lyric timings are gated
            more strictly (see strict_energy_frac / strict_voicing), shedding
            notes from instrumental passages. No lyrics -> plain thresholds.
        strict_energy_frac: energy-gate fraction applied to frames OUTSIDE the
            lyric timings (vs energy_threshold_frac inside). Higher = stricter.
        strict_voicing: voicing threshold applied to frames OUTSIDE the lyric
            timings (vs voicing_threshold inside). Higher = stricter.
        on_progress: callback for status lines.

    Returns:
        A Reference with per-frame f0 and segmented notes.
    """
    import soundfile as sf

    path = Path(path)
    if not path.exists():
        raise FileNotFoundError(path)

    def progress(msg: str) -> None:
        on_progress(msg)

    # 1+2. vocal separation (Demucs decodes the file itself), or a plain
    #    load + resample when NOT separating. Loading here too when
    #    separating would waste a full decode + resample of the song.
    instrumental: np.ndarray | None = None
    if separate:
        from .separate import separate_stems

        progress("separating vocals (demucs) — the slow step…")
        vocals, instrumental, sr = separate_stems(str(path))
    else:
        import librosa

        y, _ = librosa.load(str(path), sr=44100, mono=True)
        progress(f"loaded {path.name} ({len(y) / 44100:.1f}s @ 44.1 kHz)")
        vocals, instrumental, sr = y, None, 44100

    if save_vocals is not None:
        sf.write(str(save_vocals), vocals, sr)
        progress(f"wrote {save_vocals}")
    if save_instrumental is not None and instrumental is not None:
        # instrumental is (2, T) stereo; soundfile wants (T, 2).
        sf.write(str(save_instrumental), instrumental.T, sr)
        progress(f"wrote {save_instrumental}")

    # 3. pitch detection
    from .pitch import detect_pitch

    progress(f"detecting pitch (crepe:{model})…")
    f0, voice, hop = detect_pitch(vocals, sr=sr, model=model)

    # 4. post-processing
    # Lyrics-aware gating: when lyrics are provided, frames OUTSIDE the lyric
    # timings are gated more strictly (dropping non-vocal frames from
    # instrumental passages), while frames INSIDE the lyrics keep the lenient
    # defaults. With no lyrics, the plain thresholds apply.
    in_lyrics = lyrics_mask(hop, len(f0), lyrics) if lyrics else None
    # Energy gate first: CREPE hallucinates confident pitch on the noise floor
    # (e.g. a piano intro the separator reduced to near-silence), so drop
    # frames whose local RMS is at the floor before trusting its voicing.
    f0, voice = energy_gate(
        f0, voice, vocals, sr, hop,
        threshold_frac=energy_threshold_frac,
        in_lyrics=in_lyrics,
        strict_frac=strict_energy_frac if in_lyrics is not None else None,
    )
    f0, voice = gate_voicing(
        f0, voice, voicing_threshold,
        in_lyrics=in_lyrics,
        strict_threshold=strict_voicing if in_lyrics is not None else None,
    )
    f0, voice = fill_gaps(f0, voice, hop)
    f0 = median_filter(f0, k=5)
    # Spectral octave correction: uses the vocal stem's harmonic content to
    # fix CREPE octave errors. (The old per-run heuristic fix_octaves is NOT
    # used here — its running prior gets stuck on a wrong octave and reverts
    # the spectral correction.)
    f0 = fix_octaves_spectral(f0, voice, vocals, sr, hop)

    # 5. note segmentation
    notes = segment_notes(f0, hop, min_frames=min_frames)
    progress(f"segmented {len(notes)} notes")

    return Reference(
        source=path.name,
        sample_rate=sr,
        f0=f0.astype(np.float32),
        voice=voice.astype(np.float32),
        hop=hop,
        notes=notes,
    )


def _encode_mp3(wav_path: Path, mp3_path: Path, kbps: int = 192) -> bool:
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
    if _encode_mp3(wav, mp3):
        try:
            return mp3.read_bytes(), "mp3"
        finally:
            mp3.unlink(missing_ok=True)
    return wav.read_bytes(), "wav"
