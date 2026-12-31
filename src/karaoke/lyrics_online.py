"""Online lyrics lookup (LRCLIB) + verified selection against a local transcript.

LRCLIB (https://lrclib.net) is a free, open, keyless lyrics database that
returns time-synced LRC lyrics. It is used here as an *enhancement* over the
local faster-whisper transcription: official lyrics have cleaner text and
tighter timing, which improves the lyrics-aware note gating.

The catch: a lookup by (artist, title) can hit the WRONG song. YouTube
titles and channels are unreliable — the title is often "Artist - Song" with
an unrelated channel name. So online lyrics are never accepted on the
strength of the metadata alone: ``select_lyrics`` only accepts a fetched
sheet when it can be *verified* against the whisper transcription of the
actual audio — a high fraction of the transcribed words must appear in the
fetched sheet. When verification is impossible (no transcription, or too
short to be meaningful), the local lines are kept.

A verified sheet is also re-timed onto the transcript: LRCLIB timestamps
describe the studio recording, but a YouTube upload often carries an intro
(or a slightly different master), so the official lines can start a few
seconds off from where the audio actually sings. The sheet is shifted by
the median offset of the text-matched lines (kept as-is when no single
shift is supported).

Uses only the standard library (``http.client``) — no new dependency.
"""
from __future__ import annotations

import difflib
import http.client
import json
import re
import statistics
import urllib.parse
from typing import Any

LRCLIB_API = "https://lrclib.net/api"

# LRCLIB requires a descriptive User-Agent.
USER_AGENT = "karaoke/0.1 (open-source karaoke pitch-reference tool)"

# Descriptor tokens dropped from titles before a lookup ("Official Video",
# "Lyrics", "HD", ...). Compared against the lowercased whole token.
_TITLE_STOPWORDS = {
    "official",
    "video",
    "visualizer",
    "lyrics",
    "lyric",
    "audio",
    "music",
    "hd",
    "4k",
    "remaster",
    "remastered",
    "live",
    "cover",
    "single",
    "full",
    "explicit",
    "clean",
    "youtube",
    "vevo",
}

_PAREN_RE = re.compile(r"[\(\[\{][^\)\]\}]*[\)\]\}]")
# "[mm:ss]text" / "[mm:ss.xx]text" (one timestamp per line; LRCLIB returns
# the simple form). The fraction is centiseconds in classic LRC, sometimes
# milliseconds — scale by its own length.
_LRC_LINE_RE = re.compile(r"^\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]\s*(.*)$")


def clean_title(text: str) -> str:
    """Normalize a title/artist string for a lyrics lookup.

    Strips parentheticals ("(Official Video)"), drops descriptor tokens
    ("official", "lyrics", "hd", ...), and collapses whitespace.
    """
    t = _PAREN_RE.sub(" ", text or "")
    tokens = [tok for tok in re.split(r"\W+", t) if tok]
    kept = [tok for tok in tokens if tok.lower() not in _TITLE_STOPWORDS]
    return " ".join(kept)


def parse_candidates(
    title: str, artist: str, max_candidates: int = 4
) -> list[tuple[str, str]]:
    """Build (artist, track) lookup candidates from an unreliable title.

    YouTube titles are often "Artist - Song" while the channel is unrelated,
    so the title-embedded split is tried first, then the channel as artist.
    Most-likely first, duplicates dropped. The split happens on the RAW title
    (clean_title strips the " - " separator itself).
    """
    raw = (title or "").strip()
    a = clean_title(artist)
    cands: list[tuple[str, str]] = []

    def add(ar: str, ti: str) -> None:
        ar, ti = ar.strip(), ti.strip()
        if ar and ti and (ar, ti) not in cands:
            cands.append((ar, ti))

    if " - " in raw:
        left, right = raw.split(" - ", 1)
        add(clean_title(left), clean_title(right))  # title-embedded artist
        add(a, clean_title(right))  # the channel is often the real artist
    else:
        add(a, clean_title(raw))  # only the channel is available as artist
    return cands[:max_candidates]


def _http_get_json(url: str, timeout: float = 15.0) -> Any | None:
    """GET ``url`` and parse the JSON body; ``None`` on any HTTP/URL error.

    Uses ``HTTPSConnection`` (HTTPS-only by construction); a non-https URL
    is refused outright.
    """
    parts = urllib.parse.urlparse(url)
    if parts.scheme != "https" or not parts.netloc:
        return None
    path = parts.path + (f"?{parts.query}" if parts.query else "")
    try:
        conn = http.client.HTTPSConnection(parts.netloc, timeout=timeout)
        try:
            conn.request("GET", path, headers={"User-Agent": USER_AGENT})
            resp = conn.getresponse()
            if resp.status != 200:
                return None
            return json.loads(resp.read().decode("utf-8"))
        finally:
            conn.close()
    except (OSError, json.JSONDecodeError, ValueError):
        return None


def fetch_lrclib(
    artist: str, track: str, timeout: float = 15.0
) -> list[dict[str, Any]]:
    """Query LRCLIB ``/api/search`` for (artist, track).

    Returns a list of match dicts (possibly empty). Any network/HTTP failure
    yields an empty list — the API is optional infrastructure, never fatal.
    """
    params = urllib.parse.urlencode({"artist_name": artist, "track_name": track})
    data = _http_get_json(f"{LRCLIB_API}/search?{params}", timeout=timeout)
    if not isinstance(data, list):
        return []
    return [d for d in data if isinstance(d, dict)]


def parse_lrc(synced: str) -> list[dict[str, Any]]:
    """Parse LRC ``[mm:ss.xx]text`` lines into ``{"start", "end", "text"}``.

    Times are seconds. A line's ``end`` is the NEXT line's start (LRC has no
    per-line end); the final line gets a 4s tail. Metadata tags (``[ti:…]``),
    blank lines, and lines with no alphanumeric content are dropped.
    """
    lines: list[dict[str, Any]] = []
    for raw in (synced or "").splitlines():
        m = _LRC_LINE_RE.match(raw.strip())
        if not m:
            continue
        mm, ss, frac, text = m.groups()
        text = text.strip()
        if not text or text.startswith("["):
            continue  # blank, or a metadata tag like [ti:Title]
        if not "".join(ch for ch in text if ch.isalnum()):
            continue
        start = int(mm) * 60 + int(ss) + (int(frac) / 10 ** len(frac) if frac else 0.0)
        lines.append({"start": float(start), "end": 0.0, "text": text})
    lines.sort(key=lambda line: line["start"])
    for i, line in enumerate(lines):
        nxt = lines[i + 1]["start"] if i + 1 < len(lines) else None
        line["end"] = nxt if (nxt is not None and nxt > line["start"]) else line["start"] + 4.0
    return lines


def _as_float(v: Any) -> float | None:
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def fetch_lyrics(
    candidates: list[tuple[str, str]],
    duration: float | None = None,
    timeout: float = 15.0,
) -> tuple[list[dict[str, Any]], dict[str, Any]] | None:
    """Look up synced LRC lyrics for the first candidate that matches.

    When ``duration`` is known, a match must be within a tolerance
    (±15%, at least ±10s) and the closest one wins — this disambiguates
    live versions, covers, and same-titled songs. Returns
    ``(lines, entry)`` — the parsed ``{"start", "end", "text"}`` lines and
    the matched LRCLIB entry (carrying canonical ``artistName`` /
    ``trackName`` — the API uses camelCase field names) — or ``None`` when
    nothing matches.
    """
    for artist, track in candidates:
        best: tuple[float, dict[str, Any]] | None = None
        for entry in fetch_lrclib(artist, track, timeout=timeout):
            synced = entry.get("syncedLyrics")
            if not synced:
                continue
            d = _as_float(entry.get("duration"))
            if duration is not None and d is None:
                continue
            delta = abs(d - duration) if (d is not None and duration is not None) else 0.0
            if duration is not None and delta > max(10.0, 0.15 * duration):
                continue
            if best is None or delta < best[0]:
                best = (delta, entry)
        if best is not None:
            return parse_lrc(best[1]["syncedLyrics"]), best[1]
    return None


def _norm_text(text: str) -> str:
    """Lowercase a lyric line and strip everything that is not alnum."""
    return "".join(ch for ch in (text or "").lower() if ch.isalnum())


def _match_candidates(
    whisper: list[dict], online: list[dict], text_threshold: float = 0.75
) -> list[tuple[int, float]]:
    """(whisper index, offset) for every text-matching whisper/sheet pair.

    The O(W x O) SequenceMatcher scan both verification passes need;
    computed once and shared when the caller runs both. A length-ratio
    prefilter skips pairs whose best possible ratio is below threshold.
    """
    cands: list[tuple[int, float]] = []
    w_texts = [_norm_text(line.get("text", "")) for line in whisper]
    o_texts = [_norm_text(line.get("text", "")) for line in online]
    for i, wt in enumerate(w_texts):
        if not wt:
            continue
        for j, ot in enumerate(o_texts):
            if not ot:
                continue
            if 2 * min(len(wt), len(ot)) / (len(wt) + len(ot)) < text_threshold:
                continue
            if difflib.SequenceMatcher(None, wt, ot).ratio() >= text_threshold:
                cands.append(
                    (i, float(whisper[i]["start"]) - float(online[j]["start"]))
                )
    return cands


def _timing_aligned(
    whisper: list[dict],
    online: list[dict],
    tol_s: float = 2.5,
    text_threshold: float = 0.75,
    cands: list[tuple[int, float]] | None = None,
) -> bool:
    """True if the transcribed lines line up with the sheet at one offset.

    A verification for transcripts too short for word coverage: every
    transcribed line must text-match some sheet line (character similarity
    >= ``text_threshold``), and all the matches must agree on a single time
    offset (spread <= ``tol_s``). A hallucinated phrase has no sheet match
    at all; a different song's matches scatter across the sheet; only the
    genuine song places every line at one consistent offset. Repeated lines
    (a hook) match many sheet lines, so the check looks for a window of
    width ``tol_s`` covering every transcribed line, not one exact offset.
    """
    if cands is None:
        cands = _match_candidates(whisper, online, text_threshold)
    # At least 2 lines are needed to establish a consistent offset.
    if len({i for i, _ in cands}) < 2:
        return False
    # Is there a window of width tol_s in which every whisper line has a
    # candidate offset?
    for _, center in cands:
        lo, hi = center - tol_s / 2, center + tol_s / 2
        covered = {i for i, off in cands if lo <= off <= hi}
        if len(covered) == len(whisper):
            return True
    return False


def estimate_timing_offset(
    whisper: list[dict],
    online: list[dict],
    text_threshold: float = 0.75,
    tol_s: float = 2.5,
    min_support_frac: float = 0.5,
    cands: list[tuple[int, float]] | None = None,
) -> float | None:
    """Estimate the (whisper - sheet) time offset the two agree on.

    Used to re-time a verified LRCLIB sheet onto the transcription: the
    sheet is timed to the studio recording, but a YouTube upload often
    carries an intro (or a different master), so its timestamps can be a
    few seconds off from where the audio actually sings.

    Every whisper line is text-matched against every sheet line
    (character similarity >= ``text_threshold``); each matching pair
    contributes a candidate offset (``whisper.start - sheet.start``). The
    winning offset is the one the most *distinct* whisper lines agree on
    within a ``tol_s``-wide window — a vote, not a per-line best match,
    so a repeated hook (which text-matches many sheet instances) does not
    distort the estimate. Accepted only when at least two lines support
    it and they cover ``min_support_frac`` of the text-matched lines; the
    offset returned is the median of the supporting candidates (robust to
    stray matches). Returns ``None`` when the evidence is thin or the
    candidates scatter (a different edit of the song) — the caller then
    keeps the sheet's own timing.
    """
    if cands is None:
        cands = _match_candidates(whisper, online, text_threshold)
    if not cands:
        return None
    matched = {i for i, _ in cands}
    # Vote: the candidate offset supported by the most distinct lines.
    best_support: set[int] = set()
    best_center: float | None = None
    for _, center in cands:
        lo, hi = center - tol_s / 2, center + tol_s / 2
        support = {i for i, off in cands if lo <= off <= hi}
        if len(support) > len(best_support):
            best_support, best_center = support, center
    if best_center is None or len(best_support) < 2:
        return None
    if len(best_support) < min_support_frac * len(matched):
        return None
    lo, hi = best_center - tol_s / 2, best_center + tol_s / 2
    return statistics.median([off for _, off in cands if lo <= off <= hi])


def _norm_words(text: str) -> set[str]:
    return {
        tok
        for tok in re.split(r"\W+", (text or "").lower())
        if len(tok) > 1  # skip "a"/"i" — too common to be discriminating
    }


def lyrics_coverage(reference: list[dict], candidate: list[dict]) -> float:
    """Fraction of the reference's distinct words present in the candidate.

    ``reference`` is the local transcription (ground truth for what is
    actually in the audio); ``candidate`` is a fetched lyric sheet. High
    coverage means the same song: a transcription shorter than the official
    sheet is fine (whisper drops lines), but a different song shares few
    words.
    """
    ref_words: set[str] = set()
    for line in reference:
        ref_words |= _norm_words(line.get("text", ""))
    if not ref_words:
        return 0.0
    cand_words: set[str] = set()
    for line in candidate:
        cand_words |= _norm_words(line.get("text", ""))
    return len(ref_words & cand_words) / len(ref_words)


def _retimed(
    whisper: list[dict],
    online: list[dict],
    cands: list[tuple[int, float]] | None = None,
) -> list[dict[str, Any]]:
    """Sheet lines re-timed onto the transcript, or the sheet as-is.

    A verified LRCLIB sheet describes the studio recording; the YouTube
    audio it is verified against may start the song later (an intro) or
    earlier (a truncated upload), so the sheet's timestamps can be off by
    a constant amount from the actual singing. When
    :func:`estimate_timing_offset` finds a single shift the transcript and
    sheet agree on, every sheet line is shifted by it (text preserved —
    only the timing moves). Otherwise the sheet keeps its own timestamps:
    never worse than accepting the sheet un-re-timed.
    """
    offset = estimate_timing_offset(whisper, online, cands=cands)
    if not offset:  # None (no consistent shift) or 0.0 (already aligned)
        return online
    return [
        {**line, "start": line["start"] + offset, "end": line["end"] + offset}
        for line in online
    ]


def select_lyrics(
    whisper: list[dict] | None,
    candidates: list[tuple[str, str]],
    duration: float | None = None,
    min_words: int = 12,
    threshold: float = 0.6,
    timeout: float = 15.0,
) -> tuple[list[dict] | None, str, dict | None]:
    """Pick the best lyric lines for a song, verifying online against local.

    Returns ``(lines, source, meta)`` with source in ``{"whisper", "lrclib",
    "none"}`` and ``meta`` the matched LRCLIB entry (canonical
    ``artistName`` / ``trackName``) when source is ``"lrclib"``, else
    ``None``. Online lyrics are only accepted when verifiable: the local
    transcription must contain at least ``min_words`` distinct words, and at
    least ``threshold`` of them must appear in the fetched sheet. A
    transcript too short for that is given a stricter chance via
    :func:`_timing_aligned` (every line must text-match the sheet at one
    consistent offset). When verification fails, the local lines are kept —
    an unverified online match for the wrong song would corrupt the
    lyrics-aware note gating. A verified sheet is also re-timed onto the
    transcript (:func:`_retimed`): the sheet is shifted onto the audio's
    actual singing, and left with its own timing when no single shift is
    supported.
    """
    if not whisper:
        return (None, "none", None)
    if not candidates:
        return (whisper, "whisper", None)
    match = fetch_lyrics(candidates, duration=duration, timeout=timeout)
    if not match:
        return (whisper, "whisper", None)
    online, entry = match
    ref_words = set()
    for line in whisper:
        ref_words |= _norm_words(line.get("text", ""))
    if len(ref_words) < min_words:
        # Too few words for coverage verification — try the stricter
        # timing-aligned check (rescues badly transcribed songs: e.g. a
        # 3-line hook transcript that lines up with the official chorus).
        cands = _match_candidates(whisper, online)
        if _timing_aligned(whisper, online, cands=cands):
            return (_retimed(whisper, online, cands), "lrclib", entry)
        return (whisper, "whisper", None)
    if lyrics_coverage(whisper, online) >= threshold:
        return (_retimed(whisper, online), "lrclib", entry)
    return (whisper, "whisper", None)
