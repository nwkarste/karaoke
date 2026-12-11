"""Reference extraction pipeline: song -> Reference."""
from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

import numpy as np

from .notes import segment_notes
from .postprocess import (
    energy_gate,
    fill_gaps,
    fix_octaves_spectral,
    gate_voicing,
    median_filter,
)
from .refio import Reference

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
        on_progress: callback for status lines.

    Returns:
        A Reference with per-frame f0 and segmented notes.
    """
    import librosa
    import soundfile as sf

    path = Path(path)
    if not path.exists():
        raise FileNotFoundError(path)

    def progress(msg: str) -> None:
        on_progress(msg)

    # 1. load & resample
    y, _ = librosa.load(str(path), sr=44100, mono=True)
    progress(f"loaded {path.name} ({len(y) / 44100:.1f}s @ 44.1 kHz)")

    # 2. vocal separation
    instrumental: np.ndarray | None = None
    if separate:
        from .separate import separate_stems

        progress("separating vocals (demucs) — the slow step…")
        vocals, instrumental, sr = separate_stems(str(path))
    else:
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
    # Energy gate first: CREPE hallucinates confident pitch on the noise floor
    # (e.g. a piano intro the separator reduced to near-silence), so drop
    # frames whose local RMS is at the floor before trusting its voicing.
    f0, voice = energy_gate(
        f0, voice, vocals, sr, hop, threshold_frac=energy_threshold_frac
    )
    f0, voice = gate_voicing(f0, voice, voicing_threshold)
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
