"""Vocal separation via Demucs (lazy import — pulls in torch).

Uses the demucs >= 4.x high-level `Separator` API:

    sep = Separator(model="htdemucs")
    original, stems = sep.separate_audio_file(path)   # stems: {name: (2, T)}
"""
from __future__ import annotations

from pathlib import Path

import numpy as np


def separate_stems(
    path: str | Path, model_name: str = "htdemucs"
) -> tuple[np.ndarray, np.ndarray, int]:
    """Separate a mix into vocal and instrumental stems via Demucs.

    Returns:
        (vocals, instrumental, sample_rate) where ``vocals`` is mono float32
        (T,) and ``instrumental`` is the vocals-removed backing track as
        stereo float32 (2, T). The instrumental is ``original - vocals`` from
        the Demucs decomposition — a clean karaoke backing track.
    """
    import torch

    # Workaround: oneDNN (mkldnn) CPU convolutions SIGFPE-crash in some torch
    # builds (seen with torch 2.14+cu130 on CPU). The native ATen conv is
    # slower but stable. Re-enable (delete these two lines) on machines where
    # oneDNN is known good.
    torch.backends.mkldnn.enabled = False

    from demucs.api import Separator

    sep = Separator(model=model_name, progress=False)
    original, stems = sep.separate_audio_file(Path(path))
    key = next((k for k in stems if k.lower() == "vocals"), None)
    if key is None:
        raise RuntimeError(f"no 'vocals' stem in {sorted(stems)}")
    vocals_stem = stems[key]  # (2, T)
    vocals = vocals_stem.mean(dim=0).cpu().numpy().astype(np.float32)
    instrumental = (original - vocals_stem).cpu().numpy().astype(np.float32)
    return vocals, instrumental, sep.samplerate


def separate_vocals(
    path: str | Path, model_name: str = "htdemucs"
) -> tuple[np.ndarray, int]:
    """Separate the vocal stem from a mix.

    Returns:
        (mono float32 vocals at the model's sample rate, sample rate).
    """
    vocals, _instrumental, sr = separate_stems(path, model_name)
    return vocals, sr
