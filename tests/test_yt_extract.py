"""Tests for the YouTube->reference extraction queue (sanitization + jobs)."""
from __future__ import annotations

import pytest

from karaoke.yt_extract import (
    MAX_DURATION_S,
    ExtractJob,
    YouTubeExtractor,
    _parse_duration,
    is_youtube_url,
)


def test_is_youtube_url_accepts_real_urls():
    assert is_youtube_url("https://youtube.com/watch?v=abc123")
    assert is_youtube_url("youtube.com/watch?v=abc123")
    assert is_youtube_url("https://youtu.be/abc123")
    assert is_youtube_url("https://m.youtube.com/watch?v=abc123")
    assert is_youtube_url("https://music.youtube.com/watch?v=abc123")
    assert is_youtube_url("https://youtube.com/shorts/abc123")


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


def test_parse_duration_plain_seconds():
    assert _parse_duration("90") == 90.0
    assert _parse_duration("  90  ") == 90.0


def test_parse_duration_minutes_seconds():
    # The exact format that triggered the original bug: '3:18' -> 198s.
    assert _parse_duration("3:18") == 198.0
    assert _parse_duration("1:30") == 90.0
    assert _parse_duration("0:05") == 5.0


def test_parse_duration_hours_minutes_seconds():
    assert _parse_duration("1:02:33") == 3753.0
    assert _parse_duration("2:00:00") == 7200.0


def test_parse_duration_rejects_garbage():
    for bad in ("", "   ", "abc", "1:2:3:4", "3:x"):
        with pytest.raises(ValueError):
            _parse_duration(bad)
