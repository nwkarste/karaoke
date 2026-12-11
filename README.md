# karaoke

Karaoke pitch-reference tooling. **M0** (this): extract the vocal pitch
track from a song and save it as a `reference.json` for the live app
(see [DESIGN.md](DESIGN.md)).

## Setup

```sh
python3 -m venv .venv
.venv/bin/pip install -e ".[extract,plot,dev]"
```

(`torch` + `demucs` + `crepe` are the heavy bits; first `crepe` run
downloads its model to `~/.cache/crepe`.)

## Usage

```sh
# Full pipeline: separate vocals (Demucs) -> pitch (CREPE) -> notes
karaoke extract song.mp3 -o song.ref.json --plot

# A-cappella / vocal-only input (skip separation)
karaoke extract vocals.wav --no-separate -o vocals.ref.json

# Inspect the separated vocal stem
karaoke extract song.mp3 --vocals-out vocals.wav
```

Options:

- `--model {tiny,small,medium,large,full}` — CREPE model capacity (default `small`)
- `--voicing 0.5` — voicing probability threshold
- `--plot [PATH]` — save a pitch-curve PNG preview

## Library use

```python
from karaoke import extract

ref = extract("song.mp3", on_progress=print)
ref.save("song.ref.json")
for n in ref.notes:
    print(n.start, n.end, n.name)
```

## Layout

```
src/karaoke/
  refio.py        Reference/Note data model + JSON I/O (the contract)
  separate.py     Demucs vocal separation (lazy torch import)
  pitch.py        CREPE pitch detection (lazy torch import)
  postprocess.py  voicing gate, median filter, octave fix
  notes.py        note segmentation
  extract.py      the pipeline
  cli.py          `karaoke extract`
tests/            numpy-only tests (no torch needed)
```

Run tests: `.venv/bin/pytest`
