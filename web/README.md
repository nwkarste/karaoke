# karaoke — web app (M1)

Live karaoke pitch app. Sing into your mic and see your pitch against a saved
`reference.json`, entirely in the browser. No server.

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

## Layout

```text
src/
  reference.ts        Reference/Note types, load + validate, noteAt(), demo
  pitch/pyin.ts       NSDF pitch detector (McLeod Pitch Method) — pure TS
  pitch/pyin.test.ts  Node tests for the detector
  audio/processor.js  AudioWorklet processor (plain JS, streamed chunks)
  audio/mic.ts        MicCapture: getUserMedia + AudioContext + worklet
  live.ts             LivePitch: rolling buffer + detector per chunk
  components/
    PitchStrip.tsx    canvas: reference curve, sung pitch, playhead
    Readout.tsx       target / your note / cent deviation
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
