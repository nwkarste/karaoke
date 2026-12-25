"""Tests for the LRCLIB online-lyrics lookup + verified selection.

No network access: the HTTP layer is monkeypatched. These tests cover the
candidate parsing from unreliable "Artist - Song" titles, LRC parsing,
duration-disambiguated matching, the verification rule (online lyrics are
only accepted when they match the local transcription), and the re-timing
of a verified sheet onto the transcript.
"""
import pytest

from karaoke.lyrics_online import (
    _timing_aligned,
    clean_title,
    estimate_timing_offset,
    fetch_lyrics,
    lyrics_coverage,
    parse_candidates,
    parse_lrc,
    select_lyrics,
)

# --- clean_title / parse_candidates ---------------------------------------


def test_clean_title_strips_parentheticals_and_stopwords():
    # The " - " separator is dropped too (it is a token boundary).
    assert clean_title("Coldplay - Yellow (Official Video)") == "Coldplay Yellow"
    assert clean_title("  some song [LYRICS] 4K  ") == "some song"
    assert clean_title("Hello (Remastered)") == "Hello"


def test_clean_title_empty():
    assert clean_title("") == ""
    assert clean_title(None) == ""  # type: ignore[arg-type]


def test_parse_candidates_dashed_title():
    # "Artist - Song" in the title comes first; the (unrelated) channel is
    # tried as the artist second.
    c = parse_candidates("Coldplay - Yellow (Official Video)", "Random Channel")
    assert c[0] == ("Coldplay", "Yellow")
    assert ("Random Channel", "Yellow") in c
    # No duplicates, no empty parts.
    assert len(c) == len(set(c))
    for ar, ti in c:
        assert ar and ti


def test_parse_candidates_plain_title_uses_channel():
    assert parse_candidates("Yellow", "Coldplay") == [("Coldplay", "Yellow")]


def test_parse_candidates_no_artist_at_all():
    # No dash, no channel: nothing reasonable to try.
    assert parse_candidates("Yellow", "") == []
    assert parse_candidates("", "Coldplay") == []


def test_parse_candidates_respects_max_candidates():
    c = parse_candidates("A - B - C - D", "E", max_candidates=2)
    assert len(c) <= 2


# --- parse_lrc --------------------------------------------------------------

_LRC = (
    "[ti:Yellow]\n"
    "[ar:Coldplay]\n"
    "[00:01.50]The spirits of a cloudy sky\n"
    "[00:05.00]\n"
    "[00:05.00]They're calling your name\n"
    "[00:10.25]My skin has got your number\n"
)


def test_parse_lrc_basic():
    lines = parse_lrc(_LRC)
    assert lines == [
        {"start": 1.5, "end": 5.0, "text": "The spirits of a cloudy sky"},
        {"start": 5.0, "end": 10.25, "text": "They're calling your name"},
        {"start": 10.25, "end": 14.25, "text": "My skin has got your number"},
    ]
    # A line's end is the next line's start; the last line gets a 4s tail.
    assert all(line["end"] > line["start"] for line in lines)
    assert lines[-1]["end"] - lines[-1]["start"] == 4.0


def test_parse_lrc_drops_metadata_blank_and_noise():
    lines = parse_lrc("[00:01.00]hello\n[00:02.00]\n[00:03.00]...\n[ti:X]")
    # One real line remains; as the final line it gets a 4s tail (end = 1+4).
    assert lines == [{"start": 1.0, "end": 5.0, "text": "hello"}]


def test_parse_lrc_empty():
    assert parse_lrc("") == []
    assert parse_lrc(None) == []  # type: ignore[arg-type]


def test_parse_lrc_millisecond_fraction():
    lines = parse_lrc("[00:01.500]hello")
    assert lines[0]["start"] == 1.5


# --- fetch_lyrics (network mocked) ------------------------------------------


def _entry(synced, duration=None):
    # LRCLIB entries use camelCase field names.
    return {
        "syncedLyrics": synced,
        "duration": duration,
        "artistName": "a",
        "trackName": "t",
    }


def test_fetch_lyrics_returns_first_candidate_with_synced(monkeypatch):
    calls = []

    def fake(artist, track, timeout=15.0):
        calls.append((artist, track))
        if (artist, track) == ("A", "B"):
            return []  # no match -> try next candidate
        return [_entry("[00:01.00]hello", 200.0)]

    monkeypatch.setattr("karaoke.lyrics_online.fetch_lrclib", fake)
    match = fetch_lyrics([("A", "B"), ("C", "D")])
    assert match is not None
    lines, entry = match
    assert lines[0]["text"] == "hello"
    assert entry["trackName"] == "t"  # the matched entry is passed through
    assert calls == [("A", "B"), ("C", "D")]


def test_fetch_lyrics_prefers_closest_duration(monkeypatch):
    # Two matches for the same candidate: a 300s live version and a 210s
    # studio one. The song is 200s -> the studio version wins.
    monkeypatch.setattr(
        "karaoke.lyrics_online.fetch_lrclib",
        lambda artist, track, timeout=15.0: [
            _entry("[00:01.00]live version", 300.0),
            _entry("[00:01.00]studio version", 210.0),
        ],
    )
    match = fetch_lyrics([("A", "B")], duration=200.0)
    assert match is not None and match[0][0]["text"] == "studio version"


def test_fetch_lyrics_rejects_out_of_tolerance(monkeypatch):
    # Only a 300s match for a 200s song -> no match (not within ±15%/±10s).
    monkeypatch.setattr(
        "karaoke.lyrics_online.fetch_lrclib",
        lambda a, t, timeout=15.0: [_entry("[00:01.00]x", 300.0)],
    )
    assert fetch_lyrics([("A", "B")], duration=200.0) is None


def test_fetch_lyrics_no_duration_is_unfiltered(monkeypatch):
    monkeypatch.setattr(
        "karaoke.lyrics_online.fetch_lrclib",
        lambda a, t, timeout=15.0: [_entry("[00:01.00]x", 300.0)],
    )
    assert fetch_lyrics([("A", "B")]) is not None


def test_fetch_lyrics_skips_unsynced_entries(monkeypatch):
    # Plain lyrics only (no timing) are useless for gating.
    monkeypatch.setattr(
        "karaoke.lyrics_online.fetch_lrclib",
        lambda a, t, timeout=15.0: [{"lyrics": "plain text"}],
    )
    assert fetch_lyrics([("A", "B")]) is None


def test_fetch_lyrics_no_candidates():
    assert fetch_lyrics([]) is None


# --- lyrics_coverage / select_lyrics ----------------------------------------

_WHISPER = [
    {"start": 0.0, "end": 2.0, "text": "yellow fade the days"},
    {"start": 2.0, "end": 4.0, "text": "they are calling your name"},
    {"start": 4.0, "end": 6.0, "text": "my skin has got your number"},
    {"start": 6.0, "end": 8.0, "text": "write it on the windows"},
    {"start": 8.0, "end": 10.0, "text": "sing it till the sun comes up"},
]
# 13 distinct words (len>1): yellow, fade, days, they, calling, your, name,
# my, skin, got, number, write, windows, sing, till, sun, comes, up -> 18.

_ONLINE_SAME = [
    {"start": 1.0, "end": 3.0, "text": "Yellow, fade the days"},
    {"start": 3.0, "end": 5.0, "text": "They're calling your name"},
    {"start": 5.0, "end": 7.0, "text": "My skin has got your number"},
    {"start": 7.0, "end": 9.0, "text": "Write it on the windows"},
    {"start": 9.0, "end": 11.0, "text": "Sing it till the sun comes up"},
    {"start": 11.0, "end": 13.0, "text": "And the world will sing along"},
]

_ONLINE_DIFFERENT = [
    {"start": 1.0, "end": 3.0, "text": "Bohemian rhapsody"},
    {"start": 3.0, "end": 5.0, "text": "Is this the real life"},
    {"start": 5.0, "end": 7.0, "text": "Is this just fantasy"},
    {"start": 7.0, "end": 9.0, "text": "Caught in a landslide"},
]


def test_lyrics_coverage_same_song_is_high():
    assert lyrics_coverage(_WHISPER, _ONLINE_SAME) > 0.9


def test_lyrics_coverage_different_song_is_low():
    assert lyrics_coverage(_WHISPER, _ONLINE_DIFFERENT) < 0.3


def test_lyrics_coverage_empty_reference():
    assert lyrics_coverage([], _ONLINE_SAME) == 0.0


def _mock_online(monkeypatch, lines, entry=None):
    monkeypatch.setattr(
        "karaoke.lyrics_online.fetch_lyrics",
        lambda c, duration=None, timeout=15.0: (
            (lines, entry) if lines is not None else None
        ),
    )


def test_select_lyrics_accepts_verified_online(monkeypatch):
    entry = {"artistName": "Coldplay", "trackName": "Yellow"}
    _mock_online(monkeypatch, _ONLINE_SAME, entry)
    lines, source, meta = select_lyrics(_WHISPER, [("A", "B")])
    assert source == "lrclib"
    assert lines is not None
    assert meta is entry
    # The matched entry's canonical metadata is passed through, so the
    # caller can correct an unreliable title/artist.
    # The verified sheet is re-timed onto the transcript: every sheet line
    # here is 1s later than its transcript counterpart, so the whole sheet
    # shifts 1s earlier (text preserved, timing aligned to the audio).
    assert [l["text"] for l in lines] == [l["text"] for l in _ONLINE_SAME]
    assert [l["start"] for l in lines] == pytest.approx(
        [0.0, 2.0, 4.0, 6.0, 8.0, 10.0]
    )


def test_select_lyrics_rejects_wrong_song(monkeypatch):
    entry = {"artistName": "Queen", "trackName": "Bohemian Rhapsody"}
    _mock_online(monkeypatch, _ONLINE_DIFFERENT, entry)
    lines, source, meta = select_lyrics(_WHISPER, [("A", "B")])
    assert source == "whisper"
    assert lines is _WHISPER
    assert meta is None  # rejected match -> no metadata to trust


def test_select_lyrics_keeps_whisper_when_no_online_match(monkeypatch):
    _mock_online(monkeypatch, None)
    lines, source, meta = select_lyrics(_WHISPER, [("A", "B")])
    assert (lines, source, meta) == (_WHISPER, "whisper", None)


def test_select_lyrics_conservative_without_transcription(monkeypatch):
    # No whisper text (unavailable/failed) -> the online sheet CANNOT be
    # verified, so it is not accepted (a wrong-song match would corrupt the
    # gating).
    _mock_online(monkeypatch, _ONLINE_SAME)
    assert select_lyrics(None, [("A", "B")]) == (None, "none", None)


def test_select_lyrics_conservative_with_tiny_transcription(monkeypatch):
    # Too few distinct words to verify meaningfully -> keep whisper.
    _mock_online(monkeypatch, _ONLINE_SAME)
    tiny = [{"start": 0.0, "end": 1.0, "text": "yellow"}]
    lines, source, meta = select_lyrics(tiny, [("A", "B")])
    assert (lines, source, meta) == (tiny, "whisper", None)


def test_select_lyrics_no_candidates_keeps_whisper(monkeypatch):
    # fetch_lyrics must not even be called (no metadata to look up with).
    def boom(*a, **k):
        raise AssertionError("fetch_lyrics should not be called")

    monkeypatch.setattr("karaoke.lyrics_online.fetch_lyrics", boom)
    assert select_lyrics(_WHISPER, []) == (_WHISPER, "whisper", None)


# --- _timing_aligned (short-transcript rescue) ------------------------------

# The real-world case that motivated this: Whisper only heard the final
# chorus of "Since U Been Gone" (a 189s edit). The official LRCLIB sheet
# (synced to the same 189s version) has the hook at 176.80/180.33/184.08s;
# Whisper put it at 175.84/179.62/182.50s — one consistent ~1s offset.
_SHORT_WHISPER = [
    {"start": 175.84, "end": 178.60, "text": "Since you've been gone"},
    {"start": 179.62, "end": 182.50, "text": "Since you've been gone"},
    {"start": 182.50, "end": 186.28, "text": "Since you've been gone"},
]

_SHORT_SHEET = [
    {"start": 4.14, "end": 7.82, "text": "Here's the thing, we started out friends"},
    {"start": 13.95, "end": 18.63, "text": "Since you been gone"},
    {"start": 61.22, "end": 66.24, "text": "Since you been gone"},
    {"start": 109.03, "end": 110.42, "text": "Since you been gone"},
    {"start": 176.80, "end": 180.33, "text": "Since you been gone"},
    {"start": 180.33, "end": 184.08, "text": "Since you been gone"},
    {"start": 184.08, "end": 185.02, "text": "Since you been gone"},
]


def test_timing_aligned_accepts_consistent_offset():
    # "you've" vs "you" — the text match must tolerate small Whisper edits.
    assert _timing_aligned(_SHORT_WHISPER, _SHORT_SHEET) is True


def test_timing_aligned_rejects_scattered_offsets():
    # Same text matches, but the lines land at inconsistent offsets
    # (e.g. a different edit of the song with a cut in the middle).
    scattered = [
        {"start": 175.84, "end": 178.60, "text": "Since you've been gone"},
        {"start": 20.0, "end": 23.0, "text": "Since you've been gone"},
    ]
    assert _timing_aligned(scattered, _SHORT_SHEET) is False


def test_timing_aligned_rejects_no_text_match():
    # A hallucinated phrase that appears nowhere in the sheet.
    halluc = [
        {"start": 175.84, "end": 178.60, "text": "Little love tonight"},
        {"start": 179.62, "end": 182.50, "text": "Shining through the rain"},
    ]
    assert _timing_aligned(halluc, _SHORT_SHEET) is False


def test_timing_aligned_rejects_single_line():
    # One match can't establish a consistent offset.
    assert _timing_aligned([_SHORT_WHISPER[0]], _SHORT_SHEET) is False


def test_select_lyrics_rescues_short_transcript_via_timing(monkeypatch):
    # The end-to-end rescue: a 3-line transcript (< min_words) that lines
    # up with the sheet is accepted, with its canonical metadata.
    entry = {"artistName": "Kelly Clarkson", "trackName": "Since U Been Gone"}
    _mock_online(monkeypatch, _SHORT_SHEET, entry)
    lines, source, meta = select_lyrics(
        _SHORT_WHISPER, [("Kelly Clarkson", "Since U Been Gone")]
    )
    assert source == "lrclib"
    assert lines is not None
    assert meta is entry
    # Re-timed onto the transcript (~0.96s earlier): the hook lands on the
    # times Whisper actually heard it.
    assert [l["text"] for l in lines] == [l["text"] for l in _SHORT_SHEET]
    assert lines[4]["start"] == pytest.approx(175.84, abs=0.05)


def test_select_lyrics_short_transcript_wrong_song_rejected(monkeypatch):
    # A short transcript with no text match in the sheet stays local.
    entry = {"artistName": "Queen", "trackName": "Bohemian Rhapsody"}
    _mock_online(monkeypatch, _SHORT_SHEET, entry)
    halluc = [
        {"start": 175.84, "end": 178.60, "text": "Little love tonight"},
        {"start": 179.62, "end": 182.50, "text": "Shining through the rain"},
    ]
    lines, source, meta = select_lyrics(halluc, [("A", "B")])
    assert (lines, source, meta) == (halluc, "whisper", None)


# --- estimate_timing_offset (re-timing a verified sheet) --------------------


def test_offset_intro_shift_is_found():
    # The motivating case: a YouTube intro delays the audio 12s past the
    # studio-timed sheet. Every line agrees on +12 -> shift by +12.
    whisper = [
        {"start": 24.0, "end": 28.0, "text": "take me to the river"},
        {"start": 30.0, "end": 34.0, "text": "don't let me down now"},
    ]
    online = [
        {"start": 12.0, "end": 16.0, "text": "Take me to the river"},
        {"start": 18.0, "end": 22.0, "text": "Don't let me down now"},
    ]
    assert estimate_timing_offset(whisper, online) == pytest.approx(12.0)


def test_offset_stray_match_does_not_move_estimate():
    # A hallucinated line that text-matches a sheet line at a wildly wrong
    # offset must not move the median (stray candidates are outvoted).
    whisper = [
        {"start": 24.0, "end": 28.0, "text": "take me to the river"},
        {"start": 30.0, "end": 34.0, "text": "don't let me down now"},
        {"start": 90.0, "end": 94.0, "text": "take me to the river"},
    ]
    online = [
        {"start": 12.0, "end": 16.0, "text": "Take me to the river"},
        {"start": 18.0, "end": 22.0, "text": "Don't let me down now"},
    ]
    assert estimate_timing_offset(whisper, online) == pytest.approx(12.0)


def test_offset_repeated_hook_does_not_distort():
    # The hook appears many times in the sheet, so one transcript line
    # contributes several candidate offsets; the vote (most distinct lines
    # within one window) still finds the uniform +12s shift.
    whisper = [
        {"start": 30.0, "end": 34.0, "text": "verse line number one"},
        {"start": 45.0, "end": 49.0, "text": "since you been gone"},
    ]
    online = [
        {"start": 9.0, "end": 13.0, "text": "Since you been gone"},
        {"start": 18.0, "end": 22.0, "text": "Verse line number one"},
        {"start": 21.0, "end": 25.0, "text": "Since you been gone"},
        {"start": 33.0, "end": 37.0, "text": "Since you been gone"},
    ]
    # 30 - 18 = 12 (verse), 45 - 33 = 12 (the hook instance heard).
    assert estimate_timing_offset(whisper, online) == pytest.approx(12.0)


def test_offset_rejects_scattered_matches():
    # Same song, but the lines land at inconsistent offsets (a different
    # edit with cuts) -> no single shift is supported -> None.
    whisper = [
        {"start": 24.0, "end": 28.0, "text": "take me to the river"},
        {"start": 60.0, "end": 64.0, "text": "don't let me down now"},
    ]
    online = [
        {"start": 12.0, "end": 16.0, "text": "Take me to the river"},
        {"start": 18.0, "end": 22.0, "text": "Don't let me down now"},
    ]
    assert estimate_timing_offset(whisper, online) is None


def test_offset_rejects_single_line():
    # One match can't establish an offset.
    whisper = [{"start": 24.0, "end": 28.0, "text": "take me to the river"}]
    online = [
        {"start": 12.0, "end": 16.0, "text": "Take me to the river"},
        {"start": 18.0, "end": 22.0, "text": "Don't let me down now"},
    ]
    assert estimate_timing_offset(whisper, online) is None


def test_offset_empty_inputs():
    assert estimate_timing_offset([], _ONLINE_SAME) is None
    assert estimate_timing_offset(_WHISPER, []) is None


def test_select_lyrics_keeps_sheet_timing_when_scattered(monkeypatch):
    # Verified same song, but the sheet's timing doesn't agree with the
    # transcript on one shift (a different edit) -> the sheet is accepted
    # with its own timestamps (the pre-existing behaviour, untouched).
    entry = {"artistName": "A", "trackName": "B"}
    scattered = [
        {"start": 0.0, "end": 2.0, "text": "yellow fade the days"},
        {"start": 4.0, "end": 6.0, "text": "they are calling your name"},
        {"start": 9.0, "end": 11.0, "text": "my skin has got your number"},
        {"start": 15.0, "end": 17.0, "text": "write it on the windows"},
        {"start": 22.0, "end": 24.0, "text": "sing it till the sun comes up"},
    ]
    _mock_online(monkeypatch, scattered, entry)
    lines, source, meta = select_lyrics(_WHISPER, [("A", "B")])
    assert source == "lrclib"
    assert lines is scattered  # no consistent shift -> timing untouched
