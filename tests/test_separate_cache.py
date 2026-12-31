"""Model-cache behaviour for Demucs separation (no real model loaded)."""

from karaoke.separate import _get_separator


def test_get_separator_reuses_instance():
    constructions = []

    class FakeSeparator:
        def __init__(self, model, progress=False, jobs=0):
            constructions.append((model, progress, jobs))

    sep1 = _get_separator("htdemucs", 0, FakeSeparator)
    sep2 = _get_separator("htdemucs", 0, FakeSeparator)
    assert sep1 is sep2
    assert constructions == [("htdemucs", False, 0)]

    # A different jobs value is a distinct entry.
    sep3 = _get_separator("htdemucs", 2, FakeSeparator)
    assert sep3 is not sep1
    assert constructions[-1] == ("htdemucs", False, 2)
