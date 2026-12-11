"""Optional pitch-curve preview (matplotlib, lazy import)."""
from __future__ import annotations

from .notes import midi_to_name
from .refio import Reference


def plot_reference(ref: Reference, path: str, title: str | None = None) -> None:
    """Save a PNG of the reference f0 track with note boundaries."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import numpy as np

    t = np.arange(len(ref.f0)) * ref.hop
    voiced = ref.f0 > 0
    fig, ax = plt.subplots(figsize=(14, 5))
    ax.plot(t[voiced], ref.f0[voiced], lw=1.2, color="#1a6", label="f0")
    for n in ref.notes:
        ax.axvline(n.start, color="gray", lw=0.4, alpha=0.5)
    ax.set_yscale("log")
    midis = list(range(36, 85, 12))
    ax.set_yticks([440.0 * 2 ** (m / 12) for m in midis])
    ax.set_yticklabels([midi_to_name(m) for m in midis])
    ax.set_xlabel("time (s)")
    ax.set_ylabel("pitch")
    ax.set_title(title or ref.source)
    ax.grid(True, which="both", alpha=0.3)
    fig.tight_layout()
    fig.savefig(path, dpi=110)
    plt.close(fig)
