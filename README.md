# karaoke

Karaoke pitch tooling (see [DESIGN.md](DESIGN.md)):

- **M0 — extractor** (Python): extract the vocal pitch track from a song and
  save it as a `reference.json`.
- **M1 — live app** (React + TypeScript + Vite, in [`web/`](web/)): sing into
  your mic and see your live pitch against the saved reference, in the
  browser. No server, no build step beyond `vite`.
- **Reference server** (FastAPI + SQLite): store `reference.json` files in a
  database and serve them over HTTP, so the same song library is reachable
  from any machine that can reach the server.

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

# Write the reference + instrumental backing track straight into the database
# (no .ref.json file) — the song appears in the web app immediately
karaoke extract song.mp3 --db karaoke.db \
  --title "Mr. Brightside" --artist "The Killers"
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
- `--db PATH` — write the reference **and** the instrumental backing track
  directly into this SQLite database (the one `karaoke serve` uses). No
  `.ref.json` file is written unless `-o` is also given.
- `--title TEXT` / `--artist TEXT` — the song's title/artist for `--db`
  (defaults: the input filename / empty). Re-running with the same title+artist
  updates the existing song in place.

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

1. **Load a reference** — pick a `*.ref.json` (e.g. `song.ref.json` produced by
   the extractor) or hit **Demo phrase** to try it without a file.
2. **Start mic** — the teal line is the reference melody, the orange line is
   your live voice, and the readout shows your note + cent deviation.

How it works: mic → `AudioWorklet` (streams 1024-sample chunks) → **NSDF
pitch detector** (McLeod Pitch Method, `src/pitch/pyin.ts`) → rolling buffer
(`src/live.ts`) → canvas strip (`src/components/PitchStrip.tsx`). The
`reference.json` contract is the same file the Python extractor writes.

## Reference server (FastAPI + SQLite)

Store references in a SQLite database and serve them over HTTP, so the same
song library is reachable from any machine that can reach the server. The
reference payload is stored verbatim (the same `reference.json` the extractor
writes and the web app parses); `title`/`artist`/`duration` are mirrored as
columns for listing and search, and the slug `id` is derived from
artist+title.

```sh
pip install --no-build-isolation -e ".[serve]"   # fastapi + uvicorn
karaoke serve --db karaoke.db --host 127.0.0.1 --port 8000
```

API:

| Method   | Path                     | Description                                  |
| -------- | ------------------------ | -------------------------------------------- |
| `GET`    | `/api/references`        | list songs (id, title, artist, duration, ts) |
| `GET`    | `/api/references/{id}`   | fetch a song including its `reference` JSON  |
| `POST`   | `/api/references`        | create a song (slug auto-generated)          |
| `PUT`    | `/api/references/{id}`   | update a song's metadata + reference         |
| `DELETE` | `/api/references/{id}`   | delete a song                                |

Create/update body: `{ "title", "artist", "reference": { ...reference.json... } }`.

If `web/dist` exists (after `npm run build`), the server also serves the built
web app at `/`, so one process hosts both the API and the UI.

Schema (SQLite):

```sql
CREATE TABLE "references" (
  id          TEXT    PRIMARY KEY,  -- slug, e.g. "the-killers-mr-brightside"
  title       TEXT    NOT NULL,
  artist      TEXT    NOT NULL DEFAULT '',
  duration    REAL    NOT NULL,
  created_at  TEXT    NOT NULL,     -- ISO 8601 UTC
  updated_at  TEXT    NOT NULL,     -- ISO 8601 UTC
  data        TEXT    NOT NULL      -- the full reference.json
);
```

> **CORS:** the API allows **no cross-origin requests by default** — every
> supported deployment is same-origin (the single-process server serves the
> UI next to the API, the LAN phone/host setup puts each page and its API on
> the same listener, and the Vite dev server proxies `/api` + `/ws`). If you
> host the UI on a separate origin (e.g. a static host), set
> `KARAOKE_CORS_ORIGINS` (comma-separated) to its origin(s).
>
> **Payload limits** (the API is unauthenticated): request bodies over 512 MB
> are rejected with 413; backing tracks are capped at 256 MB decoded, the
> reference payload at 10 MB, and lyrics at 1 MB (generous for any song —
> a 10-minute song's reference is ~150 KB and its 192-kbps MP3 track ~14 MB).

## Sessions (Jackbox-style)

Share a karaoke session between the **host** (the singer's machine, which
plays the backing track + mic) and one or more **phone remotes**, the way
Jackbox shares a game between a console and players' phones.

- The host opens the main page and clicks **📡 Start session**; a short code
  appears on screen.
- Each phone opens the same server URL with `#/phone` (e.g.
  `https://<ip>:8443/#/phone`), types the code, and joins. Phones share the
  song library (same searchable picker) and can **queue songs**, control
  playback (**play/pause, restart, skip**), and adjust the shared mixer with
  **volume** and **octave** sliders — the host's backing-track level and the
  key the song is sung in (an octave down, say, for a lower voice).
- The server is the source of truth for the session state (current song,
  playing, queue, mixer volume/octave) over a WebSocket
  (`/ws/session/{code}`); the host reconciles state into real playback, and
  every client sees the same queue and mixer settings.
- The main page also shows the queue ("Up next") and a **Skip** button; the
  first song you queue becomes the current one, the rest line up behind it.

### Serving the host and phones over the LAN

The **host** (singer's machine) needs **HTTPS** to use the microphone —
browsers block `getUserMedia` on a non-`localhost` origin. But **phones reject
self-signed certificates** (there's no easy "proceed anyway"), and they don't
need a secure context (no mic). `karaoke serve` handles both at once with
`--https-port`: it runs one server (one event loop, so all session state is
shared) and puts two lightweight proxies in front — plain **HTTP** for phones
and **HTTPS** for the host.

```sh
# on the server machine (use its LAN IP)
openssl req -x509 -newkey rsa:2048 -keyout karaoke.key -out karaoke.cert \
  -days 365 -nodes -subj "/CN=<ip>" -addext "subjectAltName=IP:<ip>"

karaoke serve --db karaoke.db --host 0.0.0.0 \
  --port 8000 --https-port 8443 \
  --ssl-certfile karaoke.cert --ssl-keyfile karaoke.key
```

Then:
- **Host** opens `https://<ip>:8443/` → microphone works.
- **Phones** open `http://<ip>:8000/#/phone` → no certificate, no warning.

Both reach the same server, so the session (queue, play/pause, mixer) is
shared. The server must be reachable from the host and the phones on your LAN
(bind `0.0.0.0`, and open **both** ports in the server's firewall — e.g. on
Ubuntu):

```sh
sudo ufw allow 8000/tcp    # phones
sudo ufw allow 8443/tcp    # host
```

Without `--https-port`, the server is a single listener (plain HTTP, or HTTPS
if only `--ssl-certfile` is given) — open just that one port.

## Adding a song from YouTube

A phone can add a brand-new song straight from a YouTube URL — no computer
needed. The **phone remote** has an **Add from YouTube** box: paste a YouTube
URL and hit **Add song**. The server queues the request and processes jobs
**one at a time**:

1. validate the URL (it must be a real YouTube URL),
2. check the duration — videos longer than **10 minutes** are rejected,
3. download the audio with `yt-dlp` (converted to mp3),
4. run the extraction pipeline (reference + instrumental backing track),
5. fetch the **timestamped lyrics** — generated from the audio with
   **faster-whisper**, then enhanced with official synced lyrics from
   **LRCLIB** when they can be verified against the transcription,
6. store it in the database (idempotent by title+artist).

The phone polls the job and shows its progress (queued → downloading/
extracting → done). When it finishes, the song appears in the shared library
with its lyrics, which the karaoke page displays in sync with playback.

The server needs **`yt-dlp`** (and **`ffmpeg`**, for the mp3 conversion)
installed. The URL is sanitized and passed to `yt-dlp` as a list of arguments
(never through a shell), so a hostile URL can't inject commands.

**Lyrics:** the server transcribes the audio with **faster-whisper** (the
`extract` extra; model size via `$KARAOKE_WHISPER_MODEL`, default `medium`).
The first Whisper model download comes from HuggingFace. It then looks up
official time-synced lyrics on **LRCLIB** (free, keyless) by the video's
title/channel. YouTube titles and channels are unreliable (often
"Artist - Song" with an unrelated channel), so an online match is accepted
**only when verified against the transcription** — a high fraction of the
transcribed words must appear in the fetched sheet. A transcript too short
for that is given a stricter chance: every line must text-match the sheet at
one consistent time offset (this rescues songs Whisper only half-hears —
e.g. a 3-line hook transcript that lines up with the official chorus). When
verification fails (or the lookup misses), the Whisper lyrics are kept. A
verified match also **re-times the sheet onto the audio**: YouTube uploads
often carry an intro (or a slightly different master), so the official
timestamps can start a few seconds off from where the song actually sings —
the sheet's lines are shifted by the median time offset of the text-matched
lines (the sheet keeps its own timing when the offsets don't agree on one
shift). A verified match also **corrects the stored title/artist** to the
canonical ones from the lyrics database (the YouTube title/channel is
unreliable — and the same song re-added from a different video then merges
into one row). Lyrics are optional — if no source is available, the song is
still stored, just without lyrics.

```sh
# API (used by the phone; you can also call it directly)
curl -X POST http://<server>:8000/api/extract-jobs \
  -H 'Content-Type: application/json' \
  -d '{"url": "https://youtube.com/watch?v=..."}'   # -> 202 + a job id
curl http://<server>:8000/api/extract-jobs/<id>     # -> poll the job status
```

## Library use

```python
from karaoke import extract

ref = extract("song.mp3", on_progress=print)
ref.save("song.ref.json")
for n in ref.notes:
    print(n.start, n.end, n.name)
```

## Layout

```text
src/karaoke/
  refio.py        Reference/Note data model + JSON I/O (the contract)
  separate.py     Demucs vocal separation (lazy torch import)
  pitch.py        CREPE pitch detection (lazy torch import)
  postprocess.py  energy gate, voicing gate, gap fill, median filter,
                  spectral + heuristic octave correction
  notes.py        note segmentation
  extract.py      the pipeline
  server.py       FastAPI + SQLite reference server
  session.py      Jackbox-style session state (WebSocket)
  yt_extract.py   queued YouTube -> reference extraction
  cli.py          `karaoke extract` / `karaoke serve`
tests/            numpy-only tests (no torch needed)
web/              M1 live app (React + TS + Vite; see its README)
```

Run tests: `.venv/bin/pytest` (Python) and `cd web && npm test` (pitch).
