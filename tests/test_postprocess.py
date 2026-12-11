"""Tests for f0 post-processing (numpy only, no torch)."""
import numpy as np

from karaoke.postprocess import fix_octaves, gate_voicing, median_filter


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
