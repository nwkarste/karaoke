# karaoke — web app (M1)

Live karaoke pitch app. Sing into your mic and see your pitch against a saved
`reference.json`, entirely in the browser. Load a reference from a local
file, or pull a shared song library from the reference server (FastAPI +
SQLite).

## Run

```sh
npm install
npm run dev        # dev server (http://localhost:5173)
npm test           # pitch-detector unit tests (Node, via tsx)
npm run build      # tsc type-check + production bundle in dist/
```

## Use

1. Open the dev URL and allow the microphone when prompted.
2. **Load reference…** — pick a `*.ref.json` produced by the Python extractor
   (e.g. `../letitbe.ref.json`), or **Demo phrase** to try it with no file.
3. **Start mic** — teal is the reference melody, orange is your live voice.
   The readout shows the target note, your note, and your cent deviation
   (green < 25¢, amber < 50¢, red beyond).
4. **Score** — as you sing (and finally at the end of the song) you get a
   0-100 score from two parts: *timing* (did you sing at the right moments)
   and *pitch* (how close you were to the target).

## Server mode

Pull a shared song library from the [reference
server](../README.md#reference-server-fastapi--sqlite) instead of (or
alongside) local files:

1. Enter the server URL (e.g. `http://localhost:8000`) and hit **Load songs**
   — the song list is fetched from `GET /api/references`.
2. Pick a song from the dropdown — its reference is fetched from
   `GET /api/references/{id}` and loaded.
3. Edit the notes and **Save reference** — the changes are written back with
   `PUT /api/references/{id}`. (A reference loaded from a local file still
   saves as a download.)

The server URL is remembered in `localStorage`. The API client is
`src/api.ts` (`listSongs`/`getSong`/`saveSong`/`createSong`).

## Layout

```text
src/
  reference.ts        Reference/Note types, load + validate, noteAt(), demo
  pitch/pyin.ts       NSDF pitch detector (McLeod Pitch Method) — pure TS
  pitch/pyin.test.ts  Node tests for the detector
  audio/processor.js  AudioWorklet processor (plain JS, streamed chunks)
  audio/mic.ts        MicCapture: getUserMedia + AudioContext + worklet
  live.ts             LivePitch: rolling buffer + detector per chunk
  api.ts              reference-server client (listSongs/getSong/saveSong)
  api.test.ts         Node tests for the API client
  score.ts            final score: timing (coverage) + pitch (deviation) — pure TS
  score.test.ts       Node tests for the score
  components/
    PitchStrip.tsx    canvas: reference curve, sung pitch, playhead
    Readout.tsx       target / your note / cent deviation
    Score.tsx         final score: overall / timing / pitch
    Controls.tsx      load reference, demo, start/stop
  App.tsx             wires it together
```

## Notes

- `vite.config.ts` sets `assetsInlineLimit: 0` so the AudioWorklet processor
  is emitted as a real file — `audioWorklet.addModule()` can't load a
  base64 data: URI.
- The processor (`audio/processor.js`) is plain JS on purpose: Vite's `?url`
  import emits it verbatim (no TS compilation), and worklets can't import
  modules.
- The pitch detector is the NSDF/McLeod Pitch Method: the fundamental is the
  highest-frequency key maximum within `clarity` (0.9) of the global max,
  which resolves pure-tone octave ambiguity and picks a voice's fundamental
  over its weaker harmonics.
- The final score is `timing×0.5 + pitch×0.5` (weights in `score.ts`).
  *Timing* is the fraction of reference note time that has sung coverage;
  *pitch* is `100 - meanCents×0.5`. Singing during rests or at the wrong
  pitch lowers the score — only sung points that land on a note count.
