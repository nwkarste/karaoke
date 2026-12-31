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

import logging
import os
import queue
import re
import sqlite3
import subprocess
import tempfile
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

from .util import now_iso

log = logging.getLogger("karaoke.yt_extract")

# Reject videos longer than this (seconds) — 10 minutes.
MAX_DURATION_S = 600.0

# A reasonable YouTube URL (watch / youtu.be / music / shorts), http(s) or bare.
_YT_RE = re.compile(
    r"^(https?://)?(www\.|m\.|music\.)?(youtube\.com|youtu\.be)/\S+$",
    re.IGNORECASE,
)

# Finished jobs are kept this long for polling clients, then pruned (the
# jobs dict would otherwise grow without bound in a long-lived server).
_JOB_RETENTION_S = 86400.0  # 24 h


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
    created_at: str = field(default_factory=now_iso)
    # Set when the job leaves "processing" (internal; not serialized).
    finished_at: float | None = None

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


def _language_of(info: dict[str, Any]) -> str:
    """The Whisper language code for a yt-dlp info dict.

    ``language_code`` is the scalar ISO 639-1 string (e.g. ``"en"``). The
    ``language`` field is a LIST of ISO 639-2 codes (e.g. ``["eng"]``), so it
    can't be passed to Whisper directly — it's only a fallback source for the
    first code. Defaults to ``"en"`` when neither is present.
    """
    lang = info.get("language_code")
    if isinstance(lang, str) and lang:
        return lang
    langs = info.get("language")
    if isinstance(langs, (list, tuple)) and langs:
        return str(langs[0])
    return "en"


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


def _generate_lyrics(
    mp3_path: str, language: str | None = None
) -> list[dict[str, Any]] | None:
    """Generate timestamped lyrics from the audio (faster-whisper).

    ``language`` is the ISO 639-1 code from yt-dlp (e.g. ``"en"``,
    ``"ko"``). Falls back to ``"en"`` when not provided. Returns ``None``
    if faster-whisper is not installed or the transcription fails — lyrics
    are optional, so a failure here is not an error for the job.
    """
    log.info("transcribing %s with faster-whisper (lang=%s)…", mp3_path, language or "en")
    t0 = time.time()
    try:
        from .transcribe import transcribe

        lines = transcribe(mp3_path, language=language) or None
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

    def __init__(
        self,
        db_path: str | Path,
        workdir: str | Path | None = None,
        conn: sqlite3.Connection | None = None,
        lock: threading.Lock | None = None,
    ):
        # Shared app connection + lock (server path): reuse instead of
        # connect()ing per job, which re-ran PRAGMA/migrations/indexes and
        # bypassed the app's serialization. None -> per-job connect() fallback.
        self._conn = conn
        self._lock = lock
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
        self._prune_finished()
        return sorted(self.jobs.values(), key=lambda j: j.created_at, reverse=True)

    def _prune_finished(self) -> None:
        """Drop finished jobs older than the retention window."""
        now = time.time()
        stale = [
            jid
            for jid, j in self.jobs.items()
            if j.finished_at is not None and now - j.finished_at > _JOB_RETENTION_S
        ]
        for jid in stale:
            del self.jobs[jid]

    def _worker(self) -> None:
        while True:
            self._prune_finished()
            job_id = self._queue.get()
            job = self.jobs.get(job_id)
            if job is not None:
                self._process(job)
                if job.finished_at is None:
                    job.finished_at = time.time()

    def _process(self, job: ExtractJob) -> None:
        # Lazy imports avoid a circular import with server.py.
        from .extract import extract
        from .server import connect, upsert_song
        from .tracking import load_track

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
            raw_duration = info.get("duration")
            try:
                duration = float(raw_duration) if raw_duration else None
            except (TypeError, ValueError):
                duration = None
            if duration is not None and duration > MAX_DURATION_S:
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
                "job %s: [2/6] metadata ok — %r by %r (%s)",
                job.id, job.title, job.artist,
                f"{duration:.0f}s" if duration is not None else "duration unknown",
            )
            # 3. download + convert to mp3.
            mp3_path = str(self.workdir / f"{job.id}.mp3")
            log.info("job %s: [3/6] downloading + converting to mp3…", job.id)
            _ytdlp("-x", "--audio-format", "mp3", "-o", mp3_path, job.url)
            log.info("job %s: mp3 ready (%s)", job.id, mp3_path)
            # 4. generate the timestamped lyrics from the original mix
            #    (faster-whisper, temperature=0.0). Instrumental
            #    hallucinations are filtered in transcribe(). Lyrics are
            #    optional — a failure is not an error for the job.
            log.info("job %s: [4/6] generating lyrics (faster-whisper)…", job.id)
            # Use the language from yt-dlp (e.g. "en", "ko"); default to
            # English when not present.
            lyrics = _generate_lyrics(mp3_path, language=_language_of(info))
            # Enhancement: official synced lyrics from LRCLIB, accepted ONLY
            # when verified against the transcription. YouTube titles/
            # channels are unreliable ("Artist - Song" in the title,
            # unrelated channel), so an unverified lookup could be the wrong
            # song and corrupt the lyrics-aware note gating.
            lyrics_source = "whisper" if lyrics else "none"
            if lyrics:
                from .lyrics_online import parse_candidates, select_lyrics

                cands = parse_candidates(job.title or "", job.artist or "")
                lines, src, meta = select_lyrics(lyrics, cands, duration=duration)
                if src == "lrclib" and meta:
                    lyrics, lyrics_source = lines, "lrclib"
                    # The verified match carries canonical metadata — the
                    # YouTube title/channel is unreliable, so prefer it for
                    # the stored song. This also makes the title+artist
                    # upsert merge re-adds of the same song into one row.
                    # (LRCLIB entries use camelCase field names.)
                    if meta.get("trackName"):
                        job.title = meta["trackName"]
                    if meta.get("artistName"):
                        job.artist = meta["artistName"]
            log.info(
                "job %s: lyrics ready (%d lines, source=%s)",
                job.id, len(lyrics) if lyrics else 0, lyrics_source,
            )
            # 5. extract the reference + instrumental backing track, with
            #    lyrics-aware gating (stricter outside the lyric timings,
            #    lenient inside) so instrumental passages shed their notes.
            inst_path = str(self.workdir / f"{job.id}.inst.wav")
            log.info(
                "job %s: [5/6] extracting reference + instrumental "
                "(Demucs + CREPE — the slowest step)…", job.id,
            )
            ref = extract(mp3_path, save_instrumental=inst_path, lyrics=lyrics)
            log.info("job %s: extraction done (%d notes)", job.id, len(ref.notes))
            # Cross-check: drop phantom lyric lines that have no corresponding
            # notes (e.g. Whisper hallucinating words over an instrumental
            # intro where CREPE detected no pitched vocal content).
            if lyrics:
                from .postprocess import filter_lyrics_by_notes

                before = len(lyrics)
                lyrics = filter_lyrics_by_notes(lyrics, ref.notes)
                if len(lyrics) < before:
                    log.info(
                        "job %s: lyric cross-check: %d -> %d lines",
                        job.id, before, len(lyrics),
                    )
            # Store the instrumental as MP3 (WAV is ~10x larger; the playlist
            # can grow). load_track falls back to WAV if ffmpeg is unavailable.
            track = load_track(inst_path)
            track_bytes = track[0] if track else None
            track_format = track[1] if track else None
            # 6. store in the database (idempotent by title+artist).
            log.info("job %s: [6/6] storing in database…", job.id)
            if self._conn is not None and self._lock is not None:
                with self._lock:
                    song = upsert_song(
                        self._conn,
                        title=job.title or job.url,
                        artist=job.artist or "",
                        reference=ref.to_dict(),
                        track=track_bytes,
                        track_format=track_format,
                        lyrics=lyrics,
                    )
            else:
                conn = connect(self.db_path)
                try:
                    song = upsert_song(
                        conn,
                        title=job.title or job.url,
                        artist=job.artist or "",
                        reference=ref.to_dict(),
                        track=track_bytes,
                        track_format=track_format,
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
