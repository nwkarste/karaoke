"""Tests for f0 post-processing (numpy only, no torch)."""
import numpy as np

from karaoke.postprocess import (
    energy_gate,
    fill_gaps,
    filter_lyrics_by_notes,
    filter_notes_by_lyrics,
    fix_octaves,
    fix_octaves_spectral,
    gate_voicing,
    lyrics_mask,
    median_filter,
)
from karaoke.refio import Note


def test_gate_voicing():
    f0 = np.array([440.0, 441.0, 0.0, 442.0])
    voice = np.array([0.9, 0.6, 0.1, 0.99])
    g_f0, g_voice = gate_voicing(f0, voice, threshold=0.5)
    assert g_f0[2] == 0.0 and g_voice[2] == 0.0
    assert g_f0[0] == 440.0 and g_f0[3] == 442.0
    assert g_voice[1] == 0.6


def test_energy_gate_drops_silence_hallucination():
    # CREPE "detects" a confident pitch, but the audio is silence -> drop it.
    sr, hop, n = 16000, 0.01, 100
    f0 = np.full(n, 290.0)
    voice = np.full(n, 0.8)
    audio = np.zeros(sr)  # 1 s of silence
    out_f0, out_voice = energy_gate(f0, voice, audio, sr, hop)
    assert (out_f0 == 0).all()
    assert (out_voice == 0).all()


def test_energy_gate_keeps_vocal():
    # A real tone at a healthy level is kept.
    sr, hop, n = 16000, 0.01, 100
    f0 = np.full(n, 290.0)
    voice = np.full(n, 0.8)
    t = np.arange(sr) / sr
    audio = 0.1 * np.sin(2 * np.pi * 290 * t)
    out_f0, _ = energy_gate(f0, voice, audio, sr, hop)
    assert (out_f0 > 0).all()


def test_energy_gate_mixed_silence_then_tone():
    # First half is silence (hallucinated pitch), second half is a real tone.
    sr, hop, n = 16000, 0.01, 200  # 2 s of frames
    f0 = np.full(n, 290.0)
    voice = np.full(n, 0.8)
    total = int(2 * sr)  # audio must span all n frames
    half = total // 2
    t = np.arange(half) / sr
    audio = np.concatenate([np.zeros(half), 0.1 * np.sin(2 * np.pi * 290 * t)])
    out_f0, _ = energy_gate(f0, voice, audio, sr, hop)
    # The 250 ms RMS window bleeds across the midpoint, so assert well inside
    # each half rather than at the exact boundary.
    assert (out_f0[:80] == 0).all()  # well inside the silence half
    assert (out_f0[120:] > 0).all()  # well inside the tone half


def test_median_filter_kills_single_frame_spike():
    f0 = np.array([440.0] * 9 + [880.0] + [440.0] * 9)
    out = median_filter(f0, k=5)
    assert out[9] == 440.0
    assert np.all(out[:9] == 440.0)


def test_median_filter_preserves_unvoiced_gaps():
    f0 = np.array([440.0] * 5 + [0.0] * 4 + [440.0] * 5)
    out = median_filter(f0, k=5)
    assert np.all(out[5:9] == 0.0)
    assert np.all(out[:5] == 440.0) and np.all(out[9:] == 440.0)


def test_fix_octaves_corrects_low_run():
    # A run an octave below the context gets pulled up.
    f0 = np.array([440.0] * 10 + [0.0] * 5 + [220.0] * 10)
    out = fix_octaves(f0)
    assert np.allclose(out[:10], 440.0)
    assert np.allclose(out[15:], 440.0)


def test_fix_octaves_leaves_correct_run_alone():
    f0 = np.array([440.0] * 10 + [0.0] * 5 + [440.0] * 10)
    out = fix_octaves(f0)
    assert np.allclose(out[f0 > 0], 440.0)


def test_fix_octaves_empty():
    assert fix_octaves(np.zeros(10)).tolist() == [0.0] * 10


def test_fill_gaps_bridges_short_gap_same_pitch():
    # 10 frames A3, 50 ms gap, 10 frames A3 -> gap interpolated.
    f0 = np.array([219.0] * 10 + [0.0] * 5 + [219.0] * 10)
    voice = np.array([0.9] * 10 + [0.0] * 5 + [0.9] * 10)
    out_f0, out_voice = fill_gaps(f0, voice, hop=0.01)
    assert (out_f0 > 0).all()
    assert abs(out_f0[12] - 219.0) < 2.0
    assert (out_voice[10:15] == 0.5).all()


def test_fill_gaps_interior_points_do_not_duplicate_bounds():
    # A rising gap (50 cents, within the 50-cent limit): the interpolated
    # frames must sit strictly between the bounding frames, not duplicate
    # them (gap+2 linspace interior points).
    hi = 220.0 * 2 ** (50 / 1200)  # 50 cents above 220 Hz
    f0 = np.array([220.0] * 6 + [0.0] * 4 + [hi] * 6)
    voice = np.array([0.9] * 6 + [0.0] * 4 + [0.9] * 6)
    out_f0, _ = fill_gaps(f0, voice, hop=0.01)
    gap = out_f0[6:10]
    # Strictly increasing across the gap, bounded by the neighbors.
    assert (np.diff(gap) > 0).all()
    assert gap[0] > 220.0 and gap[-1] < hi


def test_fill_gaps_leaves_long_gap():
    # 500 ms gap is a real pause -> untouched.
    f0 = np.array([219.0] * 10 + [0.0] * 50 + [219.0] * 10)
    voice = np.array([0.9] * 10 + [0.0] * 50 + [0.9] * 10)
    out_f0, _ = fill_gaps(f0, voice, hop=0.01, max_gap_s=0.25)
    assert (out_f0[10:60] == 0).all()


def test_fill_gaps_leaves_pitch_discontinuity():
    # C4 -> E4 across a short gap is a real note change -> untouched.
    f0 = np.array([262.0] * 10 + [0.0] * 5 + [330.0] * 10)
    voice = np.array([0.9] * 10 + [0.0] * 5 + [0.9] * 10)
    out_f0, _ = fill_gaps(f0, voice, hop=0.01)
    assert (out_f0[10:15] == 0).all()


def test_fill_gaps_leaves_track_edges():
    # A gap at the very start of the track has no left boundary -> untouched.
    f0 = np.array([0.0] * 5 + [219.0] * 10)
    voice = np.array([0.0] * 5 + [0.9] * 10)
    out_f0, _ = fill_gaps(f0, voice, hop=0.01)
    assert (out_f0[0:5] == 0).all()


def _harmonic_audio(sr, F, amps, total_samples):
    """Audio with harmonics k*F at the given amplitudes (k = 1..len(amps))."""
    t = np.arange(total_samples) / sr
    audio = np.zeros(total_samples)
    for k, amp in enumerate(amps, start=1):
        audio += amp * np.sin(2 * np.pi * (k * F) * t)
    return audio


def test_fix_octaves_spectral_octave_high():
    # CREPE reports the 2nd harmonic (400 Hz); the true fundamental is 200 Hz.
    sr, F = 22050, 200.0
    hop = 512 / sr
    n = 50
    total = int(n * hop * sr) + 4096
    audio = _harmonic_audio(sr, F, [1.0, 1.5, 0.5], total)  # 2nd harmonic loudest
    f0 = np.full(n, 2 * F)  # octave too high
    voice = np.ones(n)
    out = fix_octaves_spectral(f0, voice, audio, sr, hop)
    frac = np.mean(np.abs(out - F) / F < 0.05)
    assert frac > 0.8, f"only {frac:.0%} corrected to {F} Hz"


def test_fix_octaves_spectral_octave_low():
    # CREPE reports the sub-harmonic (200 Hz); the true fundamental is 400 Hz.
    sr, F = 22050, 400.0
    hop = 512 / sr
    n = 50
    total = int(n * hop * sr) + 4096
    audio = _harmonic_audio(sr, F, [0.5, 1.5, 1.0, 0.8], total)  # 1st harmonic loudest
    f0 = np.full(n, F / 2)  # octave too low
    voice = np.ones(n)
    out = fix_octaves_spectral(f0, voice, audio, sr, hop)
    frac = np.mean(np.abs(out - F) / F < 0.05)
    assert frac > 0.8, f"only {frac:.0%} corrected to {F} Hz"


def test_fix_octaves_spectral_leaves_correct():
    # CREPE reports the true fundamental; no correction.
    sr, F = 22050, 440.0
    hop = 512 / sr
    n = 50
    total = int(n * hop * sr) + 4096
    audio = _harmonic_audio(sr, F, [1.5, 0.8, 0.5], total)  # fundamental loudest
    f0 = np.full(n, F)
    voice = np.ones(n)
    out = fix_octaves_spectral(f0, voice, audio, sr, hop)
    assert np.allclose(out, F, rtol=0.05)


def _note(start, end):
    return Note(start=start, end=end, f0=440.0, midi=69, name="A4")


def test_filter_notes_by_lyrics_drops_gap_notes():
    notes = [
        _note(1.0, 2.0),   # inside lyric line 1 (0.5-2.5)
        _note(5.0, 6.0),   # in a gap (no lyric line within 0.5s)
        _note(9.0, 10.0),  # inside lyric line 2 (8.5-10.5)
    ]
    lyrics = [
        {"start": 0.5, "end": 2.5, "text": "one"},
        {"start": 8.5, "end": 10.5, "text": "two"},
    ]
    kept = filter_notes_by_lyrics(notes, lyrics)
    assert [n.start for n in kept] == [1.0, 9.0]


def test_filter_notes_by_lyrics_keeps_edge_notes_with_margin():
    # A note just outside a lyric line is kept if within the 0.5s margin.
    notes = [_note(2.8, 3.2)]  # lyric line ends at 2.5; margin reaches 3.0
    lyrics = [{"start": 0.5, "end": 2.5, "text": "one"}]
    kept = filter_notes_by_lyrics(notes, lyrics)
    assert len(kept) == 1


def test_filter_notes_by_lyrics_no_lyrics_is_noop():
    notes = [_note(1.0, 2.0), _note(5.0, 6.0)]
    assert filter_notes_by_lyrics(notes, []) == notes
    assert filter_notes_by_lyrics(notes, None) == notes


def test_lyrics_mask():
    hop = 0.01
    n_frames = 100  # 1 second
    lyrics = [{"start": 0.25, "end": 0.5, "text": "hi"}]
    mask = lyrics_mask(hop, n_frames, lyrics)
    assert mask[25:50].all()  # inside the lyric line
    assert not mask[:25].any()
    assert not mask[50:].any()
    # No lyrics -> all False.
    assert not lyrics_mask(hop, n_frames, []).any()
    assert not lyrics_mask(hop, n_frames, None).any()


def test_gate_voicing_lyrics_aware():
    f0 = np.array([440.0, 440.0, 440.0, 440.0])
    voice = np.array([0.8, 0.8, 0.8, 0.8])
    in_lyrics = np.array([True, True, False, False])
    # Inside lyrics: threshold 0.75 (0.8 > 0.75 -> kept).
    # Outside lyrics: threshold 0.9  (0.8 < 0.9  -> dropped).
    out_f0, out_voice = gate_voicing(
        f0, voice, 0.75, in_lyrics=in_lyrics, strict_threshold=0.9
    )
    assert out_f0[0] == 440.0 and out_f0[1] == 440.0  # kept (inside lyrics)
    assert out_f0[2] == 0.0 and out_f0[3] == 0.0  # dropped (outside lyrics)
    assert out_voice[2] == 0.0 and out_voice[3] == 0.0


def test_energy_gate_lyrics_aware():
    sr = 44100
    hop = 0.01
    n_frames = 100  # 1 second
    # Constant-amplitude audio (the same RMS for every frame).
    audio = np.full(sr, 0.1)
    f0 = np.full(n_frames, 440.0)
    voice = np.ones(n_frames)
    in_lyrics = np.array([True] * 50 + [False] * 50)
    # With a constant RMS, strict_frac > 1 makes the outside-lyrics threshold
    # higher than the RMS (dropped), while the lenient inside-lyrics threshold
    # stays below it (kept).
    out_f0, _ = energy_gate(
        f0, voice, audio, sr, hop,
        threshold_frac=0.01,
        in_lyrics=in_lyrics,
        strict_frac=2.0,
    )
    assert (out_f0[:50] == 440.0).all()  # kept (inside lyrics)
    assert (out_f0[50:] == 0.0).all()  # dropped (outside lyrics)


def test_filter_lyrics_by_notes_drops_phantom_lines():
    notes = [_note(28.0, 34.0), _note(34.0, 40.0)]
    lyrics = [
        {"start": 0.0, "end": 5.0, "text": "Little Love Tonight"},  # phantom (no notes)
        {"start": 28.0, "end": 34.0, "text": "I couldn't fall asleep"},  # kept
        {"start": 34.0, "end": 40.0, "text": "Running through the daylights"},  # kept
        {"start": 50.0, "end": 55.0, "text": "phantom outro"},  # phantom (no notes)
    ]
    kept = filter_lyrics_by_notes(lyrics, notes)
    assert [line["text"] for line in kept] == [
        "I couldn't fall asleep",
        "Running through the daylights",
    ]


def test_filter_lyrics_by_notes_keeps_edge_lines_with_margin():
    # A line just outside a note is kept if within the 0.5s margin.
    notes = [_note(28.0, 34.0)]
    lyrics = [{"start": 27.0, "end": 28.5, "text": "lead-in"}]  # margin reaches 27.5
    kept = filter_lyrics_by_notes(lyrics, notes)
    assert len(kept) == 1


def test_filter_lyrics_by_notes_no_notes_is_noop():
    lyrics = [{"start": 0.0, "end": 5.0, "text": "hello"}]
    assert filter_lyrics_by_notes(lyrics, []) == lyrics
    assert filter_lyrics_by_notes(lyrics, None) == lyrics
