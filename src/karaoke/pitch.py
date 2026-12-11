"""Pitch detection via CREPE (lazy import — pulls in tensorflow).

Uses the marl/crepe (Keras) package:

    time, frequency, confidence, _ = crepe.predict(audio, sr, ...)

The model expects 16 kHz audio and resamples internally; frames are
1024 samples with a configurable hop (default 10 ms).
"""
from __future__ import annotations

import numpy as np


def detect_pitch(
    vocals: np.ndarray, sr: int = 44100, model: str = "full", step_ms: int = 10
) -> tuple[np.ndarray, np.ndarray, float]:
    """Run CREPE on a mono vocal track.

    Args:
        vocals: float32 mono audio.
        sr: its sample rate (resampled to 16 kHz internally).
        model: "tiny", "small", "medium", "large", or "full" (default: full).
        step_ms: hop between frames in milliseconds (default 10 → 100 fps).

    Returns:
        (f0 [Hz] with 0 = unvoiced, voice [0..1], hop_seconds).
    """
    import crepe

    time, frequency, confidence, _activation = crepe.predict(
        vocals,
        sr,
        model_capacity=model,
        viterbi=True,
        step_size=step_ms,
        verbose=0,
    )
    frequency = np.nan_to_num(
        np.asarray(frequency, dtype=np.float64), nan=0.0, posinf=0.0, neginf=0.0
    )
    hop = float(time[1] - time[0]) if len(time) > 1 else step_ms / 1000.0
    return frequency, np.asarray(confidence, dtype=np.float64), hop
