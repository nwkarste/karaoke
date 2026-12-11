"""Queue-based YouTube -> karaoke reference extraction, run on the server.

A phone (or any client) POSTs a YouTube URL. The server queues it and a single
worker thread processes jobs **one at a time**:

    validate URL -> check duration (<= 10 min) -> yt-dlp download mp3
    -> karaoke.extract (reference + instrumental) -> upsert into the database.

Sanitization:
  * the URL must match a real YouTube URL (``is_youtube_url``);
  * ``yt-dlp`` is invoked with a **list** of arguments (never ``shell=True``),
    so a hostile URL can't inject shell commands.

Requires ``yt-dlp`` (and ``ffmpeg`` for the mp3 conversion) on the server.
"""
from __future__ import annotations

import os
import queue
import re
import subprocess
import tempfile
import threading
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

# Reject videos longer than this (seconds) — 10 minutes.
MAX_DURATION_S = 600.0

# A reasonable YouTube URL (watch / youtu.be / music / shorts), http(s) or bare.
_YT_RE = re.compile(
    r"^(https?://)?(www\.|m\.|music\.)?(youtube\.com|youtu\.be)/\S+$",
    re.IGNORECASE,
)


def is_youtube_url(url: str) -> bool:
    """True if ``url`` looks like a YouTube URL (the sanitization gate)."""
    return bool(_YT_RE.match(url.strip()))


def _now_iso() -> str:
    # timezone.utc (not datetime.UTC) for Python 3.10 compatibility.
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


@dataclass
class ExtractJob:
    """A single YouTube->reference job and its progress."""

    id: str
    url: str
    status: str = "queued"  # queued | processing | done | error
    title: str | None = None
    artist: str | None = None
    song_id: str | None = None
    error: str | None = None
    created_at: str = field(default_factory=_now_iso)

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "url": self.url,
            "status": self.status,
            "title": self.title,
            "artist": self.artist,
            "song_id": self.song_id,
            "error": self.error,
            "created_at": self.created_at,
        }


def _ytdlp(*args: str) -> str:
    """Run ``yt-dlp`` with a list of args (no shell) and return its stdout."""
    res = subprocess.run(
        ["yt-dlp", *args],
        capture_output=True,
        text=True,
        timeout=1200,
    )
    if res.returncode != 0:
        raise RuntimeError(res.stderr.strip() or f"yt-dlp exited {res.returncode}")
    return res.stdout


def _parse_duration(s: str) -> float:
    """Parse a yt-dlp duration string into seconds.

    ``yt-dlp --get-duration`` emits a human-readable string, not a number:
    ``"90"`` (plain seconds), ``"3:18"`` (M:SS), or ``"1:02:33"`` (H:MM:SS).
    """
    s = s.strip()
    if not s:
        raise ValueError("empty duration")
    if s.isdigit():
        return float(s)
    parts = s.split(":")
    if len(parts) not in (2, 3):
        raise ValueError(f"unrecognized duration: {s!r}")
    total = 0.0
    for p in parts:
        total = total * 60 + float(p)
    return total


def _get_duration(url: str) -> float:
    """The video's duration in seconds (via yt-dlp)."""
    return _parse_duration(_ytdlp("--get-duration", url))


def _get_meta(url: str) -> tuple[str, str]:
    """The video's (title, uploader) as (title, artist)."""
    title = _ytdlp("--get-title", url).strip()
    artist = _ytdlp("--get-uploader", url).strip()
    return title, artist


class YouTubeExtractor:
    """Processes YouTube->reference jobs one at a time on a worker thread."""

    def __init__(self, db_path: str | Path, workdir: str | Path | None = None):
        self.db_path = Path(db_path)
        self.workdir = Path(workdir or tempfile.mkdtemp(prefix="karaoke_yt_"))
        self.workdir.mkdir(parents=True, exist_ok=True)
        self.jobs: dict[str, ExtractJob] = {}
        self._queue: queue.Queue[str] = queue.Queue()
        self._thread = threading.Thread(target=self._worker, daemon=True)
        self._thread.start()

    def submit(self, url: str) -> ExtractJob:
        """Validate ``url`` and enqueue a job. Raises ValueError if invalid."""
        url = url.strip()
        if not is_youtube_url(url):
            raise ValueError("not a valid YouTube URL")
        job = ExtractJob(id=uuid.uuid4().hex[:12], url=url)
        self.jobs[job.id] = job
        self._queue.put(job.id)
        return job

    def get(self, job_id: str) -> ExtractJob | None:
        return self.jobs.get(job_id)

    def list_jobs(self) -> list[ExtractJob]:
        return sorted(self.jobs.values(), key=lambda j: j.created_at, reverse=True)

    def _worker(self) -> None:
        while True:
            job_id = self._queue.get()
            job = self.jobs.get(job_id)
            if job is not None:
                self._process(job)

    def _process(self, job: ExtractJob) -> None:
        # Lazy imports avoid a circular import with server.py.
        from .extract import extract
        from .server import connect, upsert_song

        job.status = "processing"
        mp3_path: str | None = None
        inst_path: str | None = None
        try:
            # 1. duration gate (<= 10 minutes).
            duration = _get_duration(job.url)
            if duration > MAX_DURATION_S:
                job.status = "error"
                job.error = (
                    f"video is {duration:.0f}s; only videos up to "
                    f"{MAX_DURATION_S:.0f}s (10 min) are supported"
                )
                return
            # 2. title/artist from the video metadata.
            job.title, job.artist = _get_meta(job.url)
            # 3. download + convert to mp3.
            mp3_path = str(self.workdir / f"{job.id}.mp3")
            _ytdlp("-x", "--audio-format", "mp3", "-o", mp3_path, job.url)
            # 4. extract the reference + instrumental backing track.
            inst_path = str(self.workdir / f"{job.id}.inst.wav")
            ref = extract(mp3_path, save_instrumental=inst_path)
            track_bytes = (
                Path(inst_path).read_bytes() if os.path.exists(inst_path) else None
            )
            # 5. store in the database (idempotent by title+artist).
            conn = connect(self.db_path)
            try:
                song = upsert_song(
                    conn,
                    title=job.title or job.url,
                    artist=job.artist or "",
                    reference=ref.to_dict(),
                    track=track_bytes,
                    track_format="wav" if track_bytes else None,
                )
            finally:
                conn.close()
            job.status = "done"
            job.song_id = song["id"]
        except Exception as e:  # surface any failure on the job
            job.status = "error"
            job.error = str(e)
        finally:
            for p in (mp3_path, inst_path):
                if p and os.path.exists(p):
                    os.remove(p)
