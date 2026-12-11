# karaoke

Karaoke pitch tooling (see [DESIGN.md](DESIGN.md)):

- **M0 — extractor** (Python): extract the vocal pitch track from a song and
  save it as a `reference.json`.
- **M1 — live app** (React + TypeScript + Vite, in [`web/`](web/)): sing into
  your mic and see your live pitch against the saved reference, in the
  browser. No server, no build step beyond `vite`.

## Setup

Requires **Python 3.10–3.12** (newer releases lack wheels for `numba`/
`hmmlearn` and fail to build from source).

```sh
python3.11 -m venv .venv
source .venv/bin/activate
pip install "setuptools<81"
pip install --no-build-isolation -e ".[extract,plot,dev]"
```

(`torch` + `tensorflow` + `demucs` + `crepe` are the heavy bits; demucs
downloads its weights from HuggingFace on first use.)

> **Why the setuptools pin + `--no-build-isolation`?** `crepe` ships a
> legacy `setup.py` that imports `pkg_resources`, which recent setuptools
> (≥81) no longer ships. Without the pin, pip's build isolation fetches
> the latest setuptools and the `crepe` build fails with
> `ModuleNotFoundError: No module named 'pkg_resources'`.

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

- `--model {tiny,small,medium,large,full}` — CREPE model capacity (default `full`).
  `full` tracks quiet/noisy vocal stems far better (recommended); `small`
  is faster for a quick/rough reference.
- `--voicing 0.5` — voicing probability threshold (raise to drop more notes)
- `--energy-threshold 0.01` — energy gate: drop frames below this fraction of
  peak RMS (raise to drop more quiet/superfluous notes)
- `--min-frames 3` — minimum note length in frames (raise to drop short blips)
- `--plot [PATH]` — save a pitch-curve PNG preview

> **Tuning note count:** if a reference has superfluous notes, raise the
> gating, e.g. `karaoke extract song.mp3 --voicing 0.6 --energy-threshold
> 0.02 --min-frames 5`. Raising these drops more notes (a few may end up
> missing); lowering them keeps more.

## Web app (M1)

```sh
cd web
npm install
npm run dev        # local dev server
npm test           # pYIN/NSDF pitch-detector unit tests (Node)
npm run build      # type-check + production bundle in web/dist
```

Open the dev URL, allow the microphone, then:

1. **Load a reference** — pick a `*.ref.json` (e.g. `letitbe.ref.json` from
   M0) or hit **Demo phrase** to try it without a file.
2. **Start mic** — the teal line is the reference melody, the orange line is
   your live voice, and the readout shows your note + cent deviation.

How it works: mic → `AudioWorklet` (streams 1024-sample chunks) → **NSDF
pitch detector** (McLeod Pitch Method, `src/pitch/pyin.ts`) → rolling buffer
(`src/live.ts`) → canvas strip (`src/components/PitchStrip.tsx`). The
`reference.json` contract is the same file the Python extractor writes.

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
  postprocess.py  energy gate, voicing gate, gap fill, median filter,
                  spectral + heuristic octave correction
  notes.py        note segmentation
  extract.py      the pipeline
  cli.py          `karaoke extract`
tests/            numpy-only tests (no torch needed)
web/              M1 live app (React + TS + Vite; see its README)
```

Run tests: `.venv/bin/pytest` (Python) and `cd web && npm test` (pitch).
