"""Tests for the YouTube->reference extraction queue (sanitization + jobs)."""
from __future__ import annotations

from karaoke.yt_extract import (
    _JOB_RETENTION_S,
    MAX_DURATION_S,
    ExtractJob,
    YouTubeExtractor,
    _language_of,
    is_youtube_url,
    strip_query,
)


def test_is_youtube_url_accepts_real_urls():
    assert is_youtube_url("https://youtube.com/watch?v=abc123")
    assert is_youtube_url("youtube.com/watch?v=abc123")
    assert is_youtube_url("https://youtu.be/abc123")
    assert is_youtube_url("https://m.youtube.com/watch?v=abc123")
    assert is_youtube_url("https://music.youtube.com/watch?v=abc123")
    assert is_youtube_url("https://youtube.com/shorts/abc123")


def test_strip_query_drops_playlist_links():
    # A shared/related-video link with a ?list= param -> just the video.
    assert (
        strip_query("https://youtu.be/SWFA0d2vIUk?list=RDSWFA0d2vIUk")
        == "https://youtu.be/SWFA0d2vIUk"
    )
    # A watch link keeps the ?v= video id but drops ?list=.
    assert (
        strip_query("https://youtube.com/watch?v=abc123&list=RD123")
        == "https://youtube.com/watch?v=abc123"
    )
    # A watch link with no list param is unchanged.
    assert (
        strip_query("https://youtube.com/watch?v=abc123")
        == "https://youtube.com/watch?v=abc123"
    )
    # A URL with no query is unchanged.
    assert strip_query("https://youtu.be/abc123") == "https://youtu.be/abc123"
    # Whitespace is stripped.
    assert strip_query("  https://youtu.be/abc123?list=RD  ") == "https://youtu.be/abc123"


def test_is_youtube_url_rejects_non_youtube():
    assert not is_youtube_url("https://example.com/watch?v=abc")
    assert not is_youtube_url("https://vimeo.com/12345")
    assert not is_youtube_url("https://evil.com/youtube.com/watch?v=x")
    assert not is_youtube_url("")
    assert not is_youtube_url("   ")
    # No shell metacharacters can sneak in as a "URL".
    assert not is_youtube_url("youtube.com/watch?v=x; rm -rf /")
    assert not is_youtube_url("https://youtube.com/watch?v=x | cat /etc/passwd")


def test_max_duration_is_ten_minutes():
    assert MAX_DURATION_S == 600.0


def test_language_of_prefers_scalar_language_code():
    # language_code is the ISO 639-1 string Whisper wants.
    assert _language_of({"language_code": "ko", "language": ["kor"]}) == "ko"
    assert _language_of({"language_code": "en"}) == "en"


def test_language_of_falls_back_to_language_list():
    # The `language` field is a LIST (ISO 639-2) — take the first code.
    assert _language_of({"language": ["eng", "und"]}) == "eng"
    # No language info at all -> default English.
    assert _language_of({}) == "en"
    # A stray scalar in `language` (not the real shape) is ignored.
    assert _language_of({"language": "en"}) == "en"
    assert _language_of({"language": []}) == "en"


def test_extract_job_to_dict_shape():
    job = ExtractJob(id="abc", url="https://youtube.com/watch?v=abc")
    d = job.to_dict()
    assert d["id"] == "abc"
    assert d["url"] == "https://youtube.com/watch?v=abc"
    assert d["status"] == "queued"
    assert d["title"] is None
    assert d["artist"] is None
    assert d["song_id"] is None
    assert d["error"] is None
    assert isinstance(d["created_at"], str) and d["created_at"]


def test_submit_rejects_invalid_url():
    ext = YouTubeExtractor(":memory:")
    try:
        ext.submit("https://example.com/watch?v=abc")
        raise AssertionError("expected ValueError")
    except ValueError:
        pass


def test_submit_queues_a_valid_url():
    ext = YouTubeExtractor(":memory:")
    job = ext.submit("https://youtube.com/watch?v=abc123")
    assert job.status == "queued"
    assert ext.get(job.id) is job
    assert len(ext.list_jobs()) == 1
    # The worker thread picks the job up in the background (and marks it an
    # error, since there's no real yt-dlp target here) — that's fine; this
    # test only checks that the job was queued and is tracked.


def test_finished_jobs_are_pruned_after_retention():
    import time

    ext = YouTubeExtractor(":memory:")
    job = ext.jobs["old"] = ExtractJob(id="old", url="https://youtube.com/watch?v=abc123")
    job.status = "done"
    job.finished_at = time.time() - _JOB_RETENTION_S - 1
    fresh = ext.jobs["new"] = ExtractJob(id="new", url="https://youtube.com/watch?v=def456")
    fresh.status = "done"
    fresh.finished_at = time.time()  # within the retention window

    ext._prune_finished()
    assert "old" not in ext.jobs
    assert ext.get("new") is fresh
    # Active jobs are never pruned (no finished_at).
    active = ext.jobs["act"] = ExtractJob(id="act", url="https://youtube.com/watch?v=ghi789")
    ext._prune_finished()
    assert ext.get("act") is active
