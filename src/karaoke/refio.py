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
        if not isinstance(d, dict):
            raise ValueError("reference payload is not an object")
        if d.get("version") != REF_VERSION:
            raise ValueError(f"unsupported reference version: {d.get('version')}")
        frames = d.get("frames")
        if not isinstance(frames, dict):
            raise ValueError("missing frames")
        hop = frames.get("hop")
        if not isinstance(hop, (int, float)) or not hop > 0:
            raise ValueError("bad frames.hop")
        f0_list = frames.get("f0")
        voice = frames.get("voice")
        if not isinstance(f0_list, list) or not isinstance(voice, list):
            raise ValueError("frames.f0 / frames.voice must be lists")
        if len(f0_list) != len(voice):
            raise ValueError("frames.f0 / frames.voice length mismatch")
        notes = []
        for i, n in enumerate(d.get("notes") or []):
            try:
                start = float(n["start"])
                end = float(n["end"])
                note_f0 = float(n["f0"])
                midi = int(n["midi"])
                name = str(n["name"])
            except (KeyError, TypeError, ValueError) as e:
                raise ValueError(f"bad note {i}: {e}") from e
            if end <= start or note_f0 <= 0:
                raise ValueError(f"bad note {i}")
            notes.append(
                Note(start=start, end=end, f0=note_f0, midi=midi, name=name)
            )
        try:
            source = str(d["source"])
            sample_rate = int(d["sampleRate"])
        except (KeyError, TypeError, ValueError) as e:
            raise ValueError(f"bad metadata: {e}") from e
        return cls(
            source=source,
            sample_rate=sample_rate,
            f0=np.asarray(f0_list, dtype=np.float64),
            voice=np.asarray(voice, dtype=np.float64),
            hop=float(hop),
            notes=notes,
        )
