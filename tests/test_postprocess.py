"""Tests for f0 post-processing (numpy only, no torch)."""
import numpy as np

from karaoke.postprocess import fill_gaps, fix_octaves, gate_voicing, median_filter


def test_gate_voicing():
    f0 = np.array([440.0, 441.0, 0.0, 442.0])
    voice = np.array([0.9, 0.6, 0.1, 0.99])
    g_f0, g_voice = gate_voicing(f0, voice, threshold=0.5)
    assert g_f0[2] == 0.0 and g_voice[2] == 0.0
    assert g_f0[0] == 440.0 and g_f0[3] == 442.0
    assert g_voice[1] == 0.6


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
