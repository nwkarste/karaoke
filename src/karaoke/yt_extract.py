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

from dataclasses import dataclass, field
from datetime import datetime, timezone
import logging
import os
from pathlib import Path
import queue
import re
import subprocess
import tempfile
import threading
import time
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlunparse, urlparse
import uuid

log = logging.getLogger("karaoke.yt_extract")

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


def strip_query(url: str) -> str:
    """Drop the ``?list=`` playlist param from a YouTube URL (keep the video).

    Shared/related-video links carry a ``?list=RD…`` parameter that makes
    ``yt-dlp`` treat the URL as a playlist and resolve every related video —
    which hangs. We only want the single video, so discard the ``list`` param
    while preserving the video id (``?v=…`` on watch links, the path on the
    youtu.be/shorts forms).
    """
    p = urlparse(url.strip())
    params = parse_qsl(p.query, keep_blank_values=True)
    kept = [(k, v) for k, v in params if k != "list"]
    query = urlencode(kept)
    return urlunparse((p.scheme, p.netloc, p.path, p.params, query, ""))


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
    t0 = time.time()
    log.info("yt-dlp: %s", " ".join(args[:6]))
    res = subprocess.run(
        ["yt-dlp", *args],
        capture_output=True,
        text=True,
        timeout=1200,
    )
    dt = time.time() - t0
    if res.returncode != 0:
        log.error("yt-dlp failed (%.1fs): %s", dt, res.stderr.strip()[:500])
        raise RuntimeError(res.stderr.strip() or f"yt-dlp exited {res.returncode}")
    log.info("yt-dlp ok (%.1fs)", dt)
    return res.stdout


def _get_info(url: str) -> dict[str, Any]:
    """Fetch the video's metadata as a dict (via ``yt-dlp -J``).

    One call yields ``title``, ``uploader``, and ``duration`` (seconds),
    avoiding the version-specific ``--get-*`` options — e.g. ``--get-uploader``
    doesn't exist in every yt-dlp build, and ``--get-duration`` returns a
    human-readable ``"3:18"`` string rather than a number. The JSON ``duration``
    is a plain number of seconds.
    """
    import json

    log.info("fetching metadata for %s", url)
    out = _ytdlp("-J", url)
    try:
        info = json.loads(out)
    except json.JSONDecodeError as e:
        raise RuntimeError(f"yt-dlp -J returned non-JSON output: {e}") from e
    return info


def _fetch_lyrics(url: str, workdir: Path) -> list[dict[str, Any]] | None:
    """Fetch and parse the YouTube auto-subtitles into timestamped lyrics.

    Uses ``yt-dlp --write-auto-subs`` in ``json3`` format (timestamped events).
    Returns a list of ``{start, end, text}`` (seconds), or ``None`` if no
    subtitles are available — lyrics are optional, so a failure here is not an
    error for the job.
    """
    import glob
    import json

    log.info("fetching YouTube auto-captions for %s", url)
    sub_dir = workdir / "subs"
    sub_dir.mkdir(parents=True, exist_ok=True)
    res = subprocess.run(
        [
            "yt-dlp",
            "--skip-download",
            "--write-auto-subs",
            "--sub-langs", "en",
            "--sub-format", "json3",
            "-o", str(sub_dir / "lyrics"),
            url,
        ],
        capture_output=True,
        text=True,
        timeout=120,
    )
    if res.returncode != 0:
        log.info(
            "no auto-captions (yt-dlp exited %d): %s",
            res.returncode, res.stderr.strip()[:200],
        )
        return None

    files = glob.glob(str(sub_dir / "*.json3"))
    if not files:
        log.info("no auto-captions found (no .json3 file)")
        return None
    try:
        with open(files[0]) as f:
            data = json.load(f)
    except (json.JSONDecodeError, OSError):
        log.info("auto-captions file was not valid JSON")
        return None

    lyrics: list[dict[str, Any]] = []
    for event in data.get("events", []):
        start = event.get("tStartMs", 0) / 1000.0
        end = start + event.get("dDurationMs", 0) / 1000.0
        text = "".join(seg.get("utf8", "") for seg in event.get("segs", [])).strip()
        if text:
            lyrics.append({"start": start, "end": end, "text": text})
    log.info("fetched %d caption lines", len(lyrics))
    return lyrics or None


def _generate_lyrics(mp3_path: str) -> list[dict[str, Any]] | None:
    """Generate timestamped lyrics from the audio (faster-whisper fallback).

    Used when a video has no YouTube closed captions. Returns ``None`` if
    faster-whisper is not installed or the transcription fails — lyrics are
    optional, so a failure here is not an error for the job.
    """
    log.info("transcribing %s with faster-whisper…", mp3_path)
    t0 = time.time()
    try:
        from .transcribe import transcribe

        lines = transcribe(mp3_path) or None
        log.info(
            "transcription done in %.1fs (%d lines)",
            time.time() - t0, len(lines) if lines else 0,
        )
        return lines
    except Exception as e:
        log.info(
            "transcription unavailable after %.1fs: %s",
            time.time() - t0, e,
        )
        return None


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
        # Drop ?list=… playlist links (they make yt-dlp hang) — keep the video.
        url = strip_query(url)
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
        t_start = time.time()
        log.info("job %s: start (url=%s)", job.id, job.url)
        try:
            # 1. metadata (title, artist, duration) in one yt-dlp call.
            log.info("job %s: [1/6] fetching metadata…", job.id)
            info = _get_info(job.url)
            # 2. duration gate (<= 10 minutes).
            duration = float(info.get("duration") or 0.0)
            if duration > MAX_DURATION_S:
                job.status = "error"
                job.error = (
                    f"video is {duration:.0f}s; only videos up to "
                    f"{MAX_DURATION_S:.0f}s (10 min) are supported"
                )
                log.warning("job %s: rejected — too long (%.0fs)", job.id, duration)
                return
            job.title = info.get("title")
            job.artist = info.get("uploader") or info.get("channel")
            log.info(
                "job %s: [2/6] metadata ok — %r by %r (%.0fs)",
                job.id, job.title, job.artist, duration,
            )
            # 3. download + convert to mp3.
            mp3_path = str(self.workdir / f"{job.id}.mp3")
            log.info("job %s: [3/6] downloading + converting to mp3…", job.id)
            _ytdlp("-x", "--audio-format", "mp3", "-o", mp3_path, job.url)
            log.info("job %s: mp3 ready (%s)", job.id, mp3_path)
            # 4. extract the reference + instrumental backing track.
            inst_path = str(self.workdir / f"{job.id}.inst.wav")
            log.info(
                "job %s: [4/6] extracting reference + instrumental "
                "(Demucs + CREPE — the slowest step)…", job.id,
            )
            ref = extract(mp3_path, save_instrumental=inst_path)
            log.info("job %s: extraction done (%d notes)", job.id, len(ref.notes))
            track_bytes = (
                Path(inst_path).read_bytes() if os.path.exists(inst_path) else None
            )
            # 5. fetch the timestamped lyrics (auto-subtitles), if available;
            #    otherwise generate our own from the audio (faster-whisper).
            log.info("job %s: [5/6] fetching lyrics…", job.id)
            lyrics = _fetch_lyrics(job.url, self.workdir)
            if lyrics is None and mp3_path:
                log.info(
                    "job %s: no YouTube captions — transcribing with "
                    "faster-whisper (slow)…", job.id,
                )
                lyrics = _generate_lyrics(mp3_path)
            log.info(
                "job %s: lyrics ready (%d lines)",
                job.id, len(lyrics) if lyrics else 0,
            )
            # 6. store in the database (idempotent by title+artist).
            log.info("job %s: [6/6] storing in database…", job.id)
            conn = connect(self.db_path)
            try:
                song = upsert_song(
                    conn,
                    title=job.title or job.url,
                    artist=job.artist or "",
                    reference=ref.to_dict(),
                    track=track_bytes,
                    track_format="wav" if track_bytes else None,
                    lyrics=lyrics,
                )
            finally:
                conn.close()
            job.status = "done"
            job.song_id = song["id"]
            log.info(
                "job %s: done in %.1fs (song_id=%s)",
                job.id, time.time() - t_start, song["id"],
            )
        except Exception as e:  # surface any failure on the job
            job.status = "error"
            job.error = str(e)
            log.exception("job %s: FAILED after %.1fs: %s",
                          job.id, time.time() - t_start, e)
        finally:
            for p in (mp3_path, inst_path):
                if p and os.path.exists(p):
                    os.remove(p)
