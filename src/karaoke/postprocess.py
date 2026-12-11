"""Voicing gating, smoothing, and octave correction for raw f0 tracks."""
from __future__ import annotations

from collections.abc import Iterator

import numpy as np
from scipy.signal import medfilt


def _runs(mask: np.ndarray) -> Iterator[tuple[int, int]]:
    """Yield (start, end) index spans of contiguous True runs in mask."""
    start = None
    for t, v in enumerate(mask):
        if v and start is None:
            start = t
        elif not v and start is not None:
            yield start, t
            start = None
    if start is not None:
        yield start, len(mask)


def gate_voicing(
    f0: np.ndarray,
    voice: np.ndarray,
    threshold: float = 0.5,
    in_lyrics: np.ndarray | None = None,
    strict_threshold: float | None = None,
) -> tuple[np.ndarray, np.ndarray]:
    """Zero out f0 (and voice) where voicing probability is below threshold.

    When ``in_lyrics`` is provided, frames *outside* the lyric timings use the
    stricter ``strict_threshold`` (dropping more non-vocal frames), while
    frames *inside* the lyrics keep the lenient ``threshold``.
    """
    if in_lyrics is not None and strict_threshold is not None:
        thresh = np.where(in_lyrics, threshold, strict_threshold)
    else:
        thresh = threshold
    unvoiced = voice < thresh
    return np.where(unvoiced, 0.0, f0), np.where(unvoiced, 0.0, voice)


def energy_gate(
    f0: np.ndarray,
    voice: np.ndarray,
    audio: np.ndarray,
    sr: int,
    hop: float,
    threshold_frac: float = 0.01,
    absolute_floor: float = 1e-4,
    in_lyrics: np.ndarray | None = None,
    strict_frac: float | None = None,
) -> tuple[np.ndarray, np.ndarray]:
    """Zero out f0/voice where the local signal energy is at the noise floor.

    CREPE can report confident pitches on near-silence — e.g. a piano intro
    that the separator reduced to the noise floor. A frame whose local RMS is
    below the threshold is treated as unvoiced, regardless of CREPE's
    voicing confidence.

    The threshold adapts to the recording's loudness:
    ``max(absolute_floor, threshold_frac * peak_frame_rms)``.

    When ``in_lyrics`` is provided, frames *outside* the lyric timings use the
    stricter ``strict_frac`` (dropping more non-vocal frames), while frames
    *inside* the lyrics keep the lenient ``threshold_frac``.

    Returns:
        (f0, voice) with low-energy frames zeroed.
    """
    n = len(f0)
    if n == 0 or len(audio) == 0:
        return f0, voice
    a2 = np.asarray(audio, dtype=np.float64) ** 2
    csum = np.concatenate([[0.0], np.cumsum(a2)])
    half = max(1, int(0.25 * sr)) // 2  # ~250 ms window
    centers = (np.arange(n) * (hop * sr)).astype(np.int64)
    s = np.clip(centers - half, 0, len(a2))
    e = np.clip(centers + half + 1, 0, len(a2))
    winsum = csum[e] - csum[s]
    winlen = np.maximum(1, e - s)
    rms = np.sqrt(winsum / winlen)
    peak = float(rms.max())
    base = max(absolute_floor, threshold_frac * peak)
    if in_lyrics is not None and strict_frac is not None:
        # Stricter energy threshold outside the lyric timings.
        strict = max(absolute_floor, strict_frac * peak)
        threshold = np.where(in_lyrics, base, strict)
    else:
        threshold = base
    mask = rms < threshold
    if not mask.any():
        return f0, voice
    f0 = f0.copy()
    voice = voice.copy()
    f0[mask] = 0.0
    voice[mask] = 0.0
    return f0, voice


def lyrics_mask(hop: float, n_frames: int, lyrics, margin_s: float = 0.0) -> np.ndarray:
    """Per-frame boolean mask: True where the frame is inside a lyric line.

    ``lyrics`` is a list of ``{"start", "end", "text"}`` dicts (seconds). A
    frame at time ``i * hop`` is inside a lyric line if it falls within
    ``[start - margin_s, end + margin_s]``.
    """
    mask = np.zeros(n_frames, dtype=bool)
    for line in lyrics or []:
        # Half-open [start, end) so a frame exactly at the line's end time is
        # not counted as inside it.
        start = max(0, int((float(line["start"]) - margin_s) / hop))
        end = min(n_frames, int((float(line["end"]) + margin_s) / hop))
        mask[start:end] = True
    return mask


def median_filter(f0: np.ndarray, k: int = 5) -> np.ndarray:
    """Median-filter f0 within each contiguous voiced run.

    Filtering run-by-run keeps unvoiced (0) frames from leaking into the
    median window.
    """
    out = f0.copy()
    if k % 2 == 0:
        k += 1
    for s, e in _runs(f0 > 0):
        if e - s >= 2:
            out[s:e] = medfilt(f0[s:e], k)
    return out


def fill_gaps(
    f0: np.ndarray,
    voice: np.ndarray,
    hop: float,
    max_gap_s: float = 0.25,
    max_cents: float = 50.0,
) -> tuple[np.ndarray, np.ndarray]:
    """Interpolate f0 across short unvoiced gaps.

    A sustained sung note is often broken into fragments because the pitch
    tracker loses confidence on brief unvoiced moments (consonants, breaths,
    a quiet/noisy vocal stem). For each maximal unvoiced gap shorter than
    `max_gap_s` whose bounding voiced frames are within `max_cents` of each
    other, interpolate f0 (in cents, i.e. log-linear) across the gap and mark
    it voiced. Longer gaps (real pauses) and pitch-discontinuous gaps (real
    note changes) are left untouched.

    Returns:
        (f0, voice) with the gaps filled.
    """
    f0 = f0.copy()
    voice = voice.copy()
    n = len(f0)
    if n == 0:
        return f0, voice
    max_gap = max(1, int(round(max_gap_s / hop)))
    unvoiced = f0 <= 0
    for s, e in _runs(unvoiced):
        if e - s > max_gap:
            continue  # real pause
        left, right = s - 1, e
        if left < 0 or right >= n or f0[left] <= 0 or f0[right] <= 0:
            continue  # gap touches track edge
        c_left = 1200.0 * np.log2(f0[left] / 440.0)
        c_right = 1200.0 * np.log2(f0[right] / 440.0)
        if abs(c_right - c_left) > max_cents:
            continue  # real pitch change
        gap = e - s
        # gap+2 points so the endpoints are the bounding frames themselves;
        # take the interior gap points, so no frame duplicates its neighbor.
        cents = np.linspace(c_left, c_right, gap + 2)[1:-1]
        f0[s:e] = 440.0 * 2 ** (cents / 1200.0)
        voice[s:e] = 0.5  # conservative: interpolated, not measured
    return f0, voice


def fix_octaves(f0: np.ndarray) -> np.ndarray:
    """Per-run octave correction.

    For each contiguous voiced run, choose among {f0/2, f0, 2*f0} the
    candidate whose run median is closest (in octaves) to a prior — the
    previous run's corrected median, or the global voiced median for the
    first run. This is a safety net; CREPE is usually already correct.
    """
    out = f0.copy()
    voiced = f0 > 0
    runs = list(_runs(voiced))
    if not runs:
        return out
    prior = float(np.median(f0[voiced]))
    for s, e in runs:
        run = f0[s:e]
        m = float(np.median(run))
        best, best_d = m, abs(np.log2(m / prior))
        for cand in (m / 2.0, m * 2.0):
            d = abs(np.log2(cand / prior))
            if d < best_d:
                best, best_d = cand, d
        out[s:e] = run * (best / m)
        prior = best
    return out


def fix_octaves_spectral(
    f0: np.ndarray,
    voice: np.ndarray,
    audio: np.ndarray,
    sr: int,
    hop: float,
    nfft: int = 2048,
    fmin: float = 65.0,
    fmax: float = 1050.0,
    margin_db: float = 2.0,
) -> np.ndarray:
    """Spectral octave correction.

    CREPE sometimes locks onto a harmonic (an octave too high) or a
    sub-harmonic (an octave too low), and the per-run heuristic in
    ``fix_octaves`` can cascade on regional errors (a whole stretch sitting an
    octave off). For each voiced frame, score the three candidates
    ``{f0/2, f0, 2*f0}`` by their harmonic content — the mean spectral energy
    at F, 2F, 3F — and, if a neighbour clearly beats f0 by ``margin_db``,
    correct f0 to it. Restricting to these three candidates (rather than a
    global HPS peak, which locks onto spurious low fundamentals) is what keeps
    this from over-correcting.

    Returns:
        A copy of f0 with octave-corrected frames.
    """
    out = f0.copy()
    n = len(f0)
    if n == 0 or len(audio) == 0:
        return out
    a = np.asarray(audio, dtype=np.float64)
    half = nfft // 2
    win = np.hanning(nfft)
    nspec = nfft // 2 + 1  # rfft length

    def band(db: np.ndarray, freq: float) -> float:
        if freq <= 0 or freq > sr / 2:
            return -np.inf
        k = int(round(freq * nfft / sr))
        k = max(0, min(k, nspec - 1))
        lo, hi = max(0, k - 2), min(nspec, k + 3)
        return float(np.mean(db[lo:hi]))

    # Work per contiguous voiced run: averaging the spectrum over the whole
    # run suppresses per-frame noise, so only a genuine octave error (the true
    # fundamental clearly winning across the note) triggers a correction.
    # The per-frame rffts are batched into one vectorized call (a 2-D gather
    # + axis=1 rfft) instead of one Python call per frame — the frames in a
    # run overlap heavily (~4-5x), but the win is mostly the call count and
    # the per-call spectrum allocation. Batches are capped so a very long run
    # doesn't materialize a huge intermediate.
    idx = np.arange(nfft)[None, :]
    max_batch = 2048
    for s, e in _runs(f0 > 0):
        if e - s < 5:
            continue
        acc = np.zeros(nspec)
        count = 0
        for b0 in range(s, e, max_batch):
            b1 = min(b0 + max_batch, e)
            st = (np.arange(b0, b1) * (hop * sr)).round().astype(np.int64) - half
            valid = (st >= 0) & (st + nfft <= len(a))
            if not valid.any():
                continue
            frames = a[st[valid][:, None] + idx] * win
            acc += np.abs(np.fft.rfft(frames, axis=1)).sum(axis=0)
            count += int(valid.sum())
        if count < 3:
            continue
        db = 20.0 * np.log10(acc / count + 1e-12)
        m = float(np.median(f0[s:e]))
        cands = [c for c in (m / 2.0, m, 2.0 * m) if fmin <= c <= fmax]
        if m not in cands:
            continue
        scores = {
            c: (band(db, c) + band(db, 2 * c) + band(db, 3 * c)) / 3.0
            for c in cands
        }
        best = max(scores, key=lambda c: scores[c])
        if best != m and scores[best] > scores[m] + margin_db:
            out[s:e] *= best / m
    return out


def filter_notes_by_lyrics(notes, lyrics, margin_s: float = 0.5) -> list:
    """Drop notes that fall in instrumental gaps (no lyric line nearby).

    A note is kept if its ``[start, end]`` overlaps — within ``margin_s`` —
    any lyric line's ``[start, end]``. Notes in sections with no lyrics
    (instrumental intros, outros, interludes) are removed, trimming the
    extraneous notes CREPE picks up on non-vocal passages.

    ``notes`` is a list of :class:`refio.Note`; ``lyrics`` is a list of
    ``{"start", "end", "text"}`` dicts (seconds). Returns a new list; the
    caller re-derives the note indices via ``Reference.to_dict()``. With no
    lyrics the notes are returned unchanged (nothing to cross-reference).
    """
    if not lyrics:
        return list(notes)
    ranges = [
        (max(0.0, float(line["start"]) - margin_s), float(line["end"]) + margin_s)
        for line in lyrics
    ]
    return [
        n for n in notes
        if any(n.start < r_end and n.end > r_start for r_start, r_end in ranges)
    ]


def filter_lyrics_by_notes(lyrics: list[dict], notes, margin_s: float = 0.5) -> list[dict]:
    """Drop lyric lines that have no corresponding notes (phantom lyrics).

    A lyric line is kept if its ``[start, end]`` overlaps — within
    ``margin_s`` — at least one note's ``[start, end]``. Lines with no notes
    in their time range are likely phantom/hallucinated lyrics (e.g. Whisper
    inventing words over an instrumental intro where CREPE detected no
    pitched vocal content).

    This is the reverse of :func:`filter_notes_by_lyrics`: that one drops
    notes without lyrics; this one drops lyrics without notes. Together they
    cross-check each other.

    ``lyrics`` is a list of ``{"start", "end", "text"}`` dicts (seconds);
    ``notes`` is a list of :class:`refio.Note`. Returns a new list. With no
    notes the lyrics are returned unchanged (nothing to cross-reference).
    """
    if not notes:
        return list(lyrics)
    ranges = [
        (max(0.0, float(n.start) - margin_s), float(n.end) + margin_s)
        for n in notes
    ]
    return [
        line
        for line in lyrics
        if any(
            float(line["start"]) < r_end and float(line["end"]) > r_start
            for r_start, r_end in ranges
        )
    ]
