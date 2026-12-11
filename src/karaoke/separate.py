"""Vocal separation via Demucs (lazy import — pulls in torch).

Uses the demucs >= 4.x high-level `Separator` API:

    sep = Separator(model="htdemucs")
    original, stems = sep.separate_audio_file(path)   # stems: {name: (2, T)}
"""
from __future__ import annotations

from pathlib import Path

import numpy as np


def separate_vocals(
    path: str | Path, model_name: str = "htdemucs"
) -> tuple[np.ndarray, int]:
    """Separate the vocal stem from a mix.

    Returns:
        (mono float32 vocals at the model's sample rate, sample rate).
    """
    import torch

    # Workaround: oneDNN (mkldnn) CPU convolutions SIGFPE-crash in some torch
    # builds (seen with torch 2.14+cu130 on CPU). The native ATen conv is
    # slower but stable. Re-enable (delete these two lines) on machines where
    # oneDNN is known good.
    torch.backends.mkldnn.enabled = False

    from demucs.api import Separator

    sep = Separator(model=model_name, progress=False)
    _original, stems = sep.separate_audio_file(Path(path))
    key = next((k for k in stems if k.lower() == "vocals"), None)
    if key is None:
        raise RuntimeError(f"no 'vocals' stem in {sorted(stems)}")
    vocals = stems[key].mean(dim=0).cpu().numpy().astype(np.float32)
    return vocals, sep.samplerate
