"""Reference data model and JSON I/O.

The reference file is the stable contract between the (offline) extraction
pipeline and the (browser) live app. See DESIGN.md §4.
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

REF_VERSION = 1


@dataclass
class Note:
    """One segmented melody note."""

    start: float  # seconds
    end: float  # seconds
    f0: float  # Hz (median over the note's frames)
    midi: int
    name: str

    def to_dict(self) -> dict:
        return {
            "start": round(self.start, 3),
            "end": round(self.end, 3),
            "f0": round(self.f0, 3),
            "midi": self.midi,
            "name": self.name,
        }


@dataclass
class Reference:
    """Per-frame f0 track plus segmented notes for one song."""

    source: str
    sample_rate: int
    f0: np.ndarray  # Hz per frame; 0 = unvoiced
    voice: np.ndarray  # voicing probability per frame (0..1)
    hop: float  # seconds per frame
    notes: list[Note] = field(default_factory=list)

    @property
    def duration(self) -> float:
        return len(self.f0) * self.hop

    def to_dict(self) -> dict:
        return {
            "version": REF_VERSION,
            "source": self.source,
            "sampleRate": self.sample_rate,
            "frames": {
                "hop": round(self.hop, 6),
                "f0": [round(float(x), 3) for x in self.f0],
                "voice": [round(float(x), 3) for x in self.voice],
            },
            "notes": [
                {"i": i, **n.to_dict()} for i, n in enumerate(self.notes)
            ],
            "duration": round(self.duration, 3),
        }

    def save(self, path: str | Path) -> None:
        p = Path(path)
        p.write_text(json.dumps(self.to_dict(), separators=(",", ":")))

    @classmethod
    def load(cls, path: str | Path) -> Reference:
        p = Path(path)
        try:
            d = json.loads(p.read_text())
        except (OSError, json.JSONDecodeError) as e:
            raise ValueError(f"cannot read reference file {p}: {e}") from e
        if d.get("version") != REF_VERSION:
            raise ValueError(f"unsupported reference version: {d.get('version')}")
        frames = d["frames"]
        notes = [
            Note(
                start=n["start"],
                end=n["end"],
                f0=n["f0"],
                midi=n["midi"],
                name=n["name"],
            )
            for n in d.get("notes", [])
        ]
        return cls(
            source=d["source"],
            sample_rate=d["sampleRate"],
            f0=np.asarray(frames["f0"], dtype=np.float64),
            voice=np.asarray(frames["voice"], dtype=np.float64),
            hop=float(frames["hop"]),
            notes=notes,
        )
