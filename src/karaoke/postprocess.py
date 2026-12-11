"""Voicing gating, smoothing, and octave correction for raw f0 tracks."""
from __future__ import annotations

from collections.abc import Iterator

import numpy as np
from scipy.signal import medfilt


def _runs(mask: np.ndarray) -> Iterator[tuple[int, int]]:
    """Yield (start, end) index spans of contiguous True runs in mask."""
    start = None
    for t, v in enumerate(mask):
        if v and start is None:
            start = t
        elif not v and start is not None:
            yield start, t
            start = None
    if start is not None:
        yield start, len(mask)


def gate_voicing(
    f0: np.ndarray, voice: np.ndarray, threshold: float = 0.5
) -> tuple[np.ndarray, np.ndarray]:
    """Zero out f0 (and voice) where voicing probability is below threshold."""
    unvoiced = voice < threshold
    return np.where(unvoiced, 0.0, f0), np.where(unvoiced, 0.0, voice)


def median_filter(f0: np.ndarray, k: int = 5) -> np.ndarray:
    """Median-filter f0 within each contiguous voiced run.

    Filtering run-by-run keeps unvoiced (0) frames from leaking into the
    median window.
    """
    out = f0.copy()
    if k % 2 == 0:
        k += 1
    for s, e in _runs(f0 > 0):
        if e - s >= 2:
            out[s:e] = medfilt(f0[s:e], k)
    return out


def fix_octaves(f0: np.ndarray) -> np.ndarray:
    """Per-run octave correction.

    For each contiguous voiced run, choose among {f0/2, f0, 2*f0} the
    candidate whose run median is closest (in octaves) to a prior — the
    previous run's corrected median, or the global voiced median for the
    first run. This is a safety net; CREPE is usually already correct.
    """
    out = f0.copy()
    voiced = f0 > 0
    runs = list(_runs(voiced))
    if not runs:
        return out
    prior = float(np.median(f0[voiced]))
    for s, e in runs:
        run = f0[s:e]
        m = float(np.median(run))
        best, best_d = m, abs(np.log2(m / prior))
        for cand in (m / 2.0, m * 2.0):
            d = abs(np.log2(cand / prior))
            if d < best_d:
                best, best_d = cand, d
        out[s:e] = run * (best / m)
        prior = best
    return out
