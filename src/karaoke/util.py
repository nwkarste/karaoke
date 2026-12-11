"""Small shared helpers (run scanning, timestamps)."""
from __future__ import annotations

from collections.abc import Iterator
from datetime import datetime, timezone


def runs(mask) -> Iterator[tuple[int, int]]:
    """Yield (start, end) index spans of contiguous True runs in ``mask``."""
    start = None
    for t, v in enumerate(mask):
        if v and start is None:
            start = t
        elif not v and start is not None:
            yield start, t
            start = None
    if start is not None:
        yield start, len(mask)


def now_iso() -> str:
    # timezone.utc (not the datetime.UTC alias, which is 3.11+); the project
    # supports Python 3.10.
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")  # noqa: UP017
