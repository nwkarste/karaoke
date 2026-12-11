# Karaoke Pitch Coach — Feasibility & Design

## 1. Feasibility verdict

**Yes, this is very feasible.** Every required component is proven technology; the
novel work is synchronization and UX, not DSP.

| Capability | State of the art | Effort |
|---|---|---|
| Separate vocals from a song | Demucs (Meta, MIT) — SOTA source separation, 4 stems | Off-the-shelf |
| Extract pitch from vocals offline | CREPE / Basic Pitch — robust f0 + voicing | Off-the-shelf |
| Real-time mic pitch detection | pYIN (pure TS, <2 ms/frame) or DCPE (tiny CNN, WASM) | Off-the-shelf / port |
| Compare sung vs. reference | Cents math + DTW / local alignment (standard in singing assessment; see OpenU's SingScore) | Moderate |
| Sync to a YouTube video | YouTube IFrame Player API (`getCurrentTime()` as clock) | Moderate |

Prior art proving the concept: **SingScore** (OpenU, 2023) does exactly
real-time singing evaluation against a reference track; commercial karaoke
apps (Smule, Yokee) run the same pipeline. We are recombining known parts.

### The hard parts (honest list)

1. **Time synchronization** — the user starts singing "somewhere"; the video
   may have an intro. Solved with an offset calibration step + alignment
   (see §5). This is the trickiest 20% of the project.
2. **Polyphonic reference vocals** — songs with harmonies/doubles don't have
   one true f0. Solved by taking the dominant melody line + a manual
   reference editor for corrections.
3. **Mic picks up the YouTube audio** (speaker → mic echo). Solved by
   recommending headphones; optionally spectral subtraction later.
4. **Octave mismatch** — the user sings a line an octave from the original.
   Solved with auto octave-shift detection + manual ±12/±24 control.
5. **YouTube ToS** — we must *not* download/analyze YouTube audio. Playback
   uses the official iframe embed; the reference is extracted from a song
   file the user provides themselves.

Latency budget for live display (all fine):

```
audio I/O buffer      ~3–5 ms   (128-sample chunks @ 48 kHz)
analysis frame        ~43 ms    (2048 samples @ 48 kHz → ~23 fps)
pitch compute         < 2 ms    (pYIN, pure TS)
render               ~16 ms
total                ~60–100 ms  → perfectly usable for a pitch strip
```

---

## 2. Architecture overview

```
┌─────────────────────────  Part 1: reference builder (offline, CLI)
│  song.mp3 ──► Demucs (vocals stem) ──► CREPE (f0 per frame)
│           ──► post-process (median filter, voicing gate,
│               note segmentation) ──► reference.json
│
└─────────────────────────  Part 2: live app (web)
  YouTube IFrame (clock)  +  reference.json
  mic ─► AudioWorklet ─► pYIN ─► (t, f0, voiced)
        ─► clock mapping (audio clock ↔ video time)
        ─► alignment (local window / streaming DTW)
        ─► scoring + pitch-strip UI
```

**Two sources, one song.** The `reference.json` is the *vocal melody*,
extracted offline from the **original** recording (vocals present). The
YouTube video is the *instrumental backing* — usually a **karaoke version
with the vocals removed**. The singer performs the reference over the
video; the two align via the offset (§5.2). Two consequences:
- The app must **show the reference melody prominently** — the vocals are
  not audible in the video, so the strip/readout *is* the singer's score.
- The mic captures the **instrumental, not just the voice**, so live pitch
  must be **target-anchored** (§5.3a) to reject the accompaniment.

**Tech stack**

- Web app: **React + TypeScript + Vite** (works on desktop & mobile browsers)
- Audio: **Web Audio API + AudioWorklet** (mic via `getUserMedia`)
- Live pitch: **pYIN in pure TypeScript** (v1); **DCPE as WASM** (v2, more
  robust in noise)
- Reference builder: **Python library** (`demucs`, `crepe`, `librosa`) with
  thin entry points. Packaging evolution:
  - v1: CLI (`karaoke extract song.mp3 -o song.ref.json`); app loads the
    JSON via file picker.
  - v2: FastAPI wrapper over the same `extract()`; app gains a
    "Create reference" button talking to `localhost`.
  - v3 (optional): in-browser ONNX (CREPE is small enough; Demucs is the
    blocker) — app code unchanged, `reference.json` stays the contract.
- YouTube: **IFrame Player API** (play/pause/seek, `getCurrentTime()`)
- Storage: reference files as JSON, served locally / via `localStorage`

No server is required for v1.

---

## 3. Part 1 — Reference extraction (offline)

Pipeline (Python CLI: `karaoke extract song.mp3 -o song.ref.json`):

1. **Resample** to 44.1 kHz (librosa).
2. **Source separation** — `demucs --two-stems=vocals` (htdemucs model).
   Output: `vocals.wav`. (Skip for a-cappella input.)
3. **Pitch detection** — CREPE (Keras port, `crepe` 0.0.16): 16 kHz input,
   10 ms hop → 100 frames/s, each with `f0 (Hz)` and voicing confidence.
4. **Post-processing**
   - Drop frames with voicing prob < 0.5 (unvoiced gaps).
   - Median filter (3–5 frames) to kill octave jumps.
   - Octave correction: for each voiced run, compare the run's median f0
     against f0/2 and 2·f0 using a prior (e.g., melody tends to stay within
     an octave of its neighbors) and pick the best.
   - **Note segmentation**: group contiguous voiced frames whose pitch is
     stable (±25 cents) into notes → `{start, end, f0, midi, name}`.
5. **Write reference.json** (see §4).

Polyphony handling: for harmony sections, CREPE reports the dominant f0.
That's acceptable — karaoke cares about the melody line. The reference
editor (§7) lets a human fix notes that come out wrong.

Cost: Demucs is the slow step (minutes on CPU for a 4-min song, seconds on
GPU). Everything else is fast. Fine for an offline tool.

## 4. Reference file format

```jsonc
{
  "version": 1,
  "source": "song.mp3",
  "sampleRate": 44100,
  "frames": {                 // per-frame f0 (~78 fps); compact arrays
    "hop": 0.01279,            // seconds per frame
    "f0":     [0, 0, 261.6, 262.0, ...],   // Hz; 0 = unvoiced
    "voice":  [0, 0, 0.97, 0.98, ...]      // voicing probability
  },
  "notes": [                  // segmented melody, used for scoring + editing
    { "i": 0, "start": 12.34, "end": 13.10, "f0": 329.6, "midi": 64, "name": "E4" }
  ],
  "duration": 214.6
}
```

A 4-minute song ≈ 19k frames ≈ ~1 MB as JSON. Fine. (Optional later:
Float32 base64 to halve size.)

`notes[]` is the unit of scoring and the unit of the reference editor.
`frames[]` is the unit of the pitch-strip rendering and alignment.

## 5. Part 2 — Live analysis

### 5.1 Audio pipeline

```
getUserMedia({audio})
  → AudioContext (48 kHz)
  → MediaStreamSource
  → AnalyserNode/AudioWorklet  (worklet receives 128-sample chunks)
  → ring buffer accumulates 2048-sample frames
  → pYIN(frame) → { f0, voiced }        // < 2 ms
  → timestamp = AudioContext.currentTime (NOT wall clock)
  → push {t_audio, f0, voiced} to a rolling window (~10 s)
```

Key detail: **`AudioContext.currentTime` is the clock**, not
`performance.now()`/wall time — it advances with audio and is the only
sample-accurate time base in the browser.

### 5.2 Clock mapping (video ↔ audio)

The reference lives in *song time*. The YouTube video gives *video time*.
We maintain a linear mapping:

```
t_song = t_video + offset        // offset set at calibration, may be < 0
```

- `t_video` comes from the player's `getCurrentTime()` (poll ~10 Hz).
- Calibration (§5.4) sets `offset` so the video clock lands on the song.
- If the player buffers/pauses, scoring pauses (we can detect via
  `player.getVideoLoadedFraction()` / pause events) — no false penalties.

The sung frames' `t_audio` is converted to song time via a second mapping
(`t_song = t_audio - t_audio_at_sync + t_song_at_sync`), established when
the user presses *Start*. Both mappings reduce to "video clock is the
source of truth" once sync is set.

### 5.3 Alignment & comparison

Two tiers (ship v1 first):

- **v1 — local window match:** for each sung voiced frame at song time
  `t`, search reference frames in `[t − 250 ms, t + 250 ms]` for the
  closest voiced pitch; take the median cents difference over the last
  ~500 ms with hysteresis (don't jump the match unless a better one
  persists). Cheap, robust, and enough when the video clock is accurate —
  the only thing we're really correcting is the singer's small lead/lag.
- **v2 — streaming DTW:** Sakoe–Chiba banded online DTW between the sung
  f0 stream and the reference (band ≈ ±1 s, since both advance at ~1×).
  Gives a principled sung-frame → reference-frame mapping, better
  timing score, and smoother display. Standard technique (SingScore uses
  the same family of methods).

**Cents math:** `cents = 1200 · log2(f_sung / f_ref)`.

Scoring (per reference note `n`):
- `pitchScore(n)  = 1 − clamp(|median cents| / 100, 0, 1)`  (±100 c = full penalty)
- `stableScore(n) = 1 − clamp(std cents / 50, 0, 1)`
- `songScore = mean over sung notes of (0.7·pitch + 0.3·stable) × coverage`
  where `coverage = sung notes / total notes`.
- Timing component (v2): from DTW path cost.

Display thresholds: **±25 c green, ±50 c yellow, >±50 c red** (±50 cents is
half a semitone — the conventional "close enough" line).

### 5.3a Target-anchored pitch (karaoke / instrumental-only videos)

Because the video is instrumental-only, the mic captures the singer's voice
*and* the accompaniment. The NSDF detector returns the loudest periodic
source, which can be the instrumental. We gate on the **known target**:
- At song time `t`, the target is `noteAt(effRef, t)`.
- Accept a detected pitch only if it is within ±`targetWindow` cents
  (default 150) of that target; otherwise treat the frame as unvoiced.
- The accompaniment plays a different pitch than the melody, so it is
  generally rejected while the singer's voice (tracking the melody) is
  accepted. This extends the existing energy / high-band / stability gates
  and is the key robustness win for karaoke videos.
- Headphones are still strongly recommended to cut speaker→mic bleed.

### 5.4 Sync calibration (the UX-critical step)

1. User pastes YouTube URL → video embeds; app loads the matching
   `reference.json` (by filename, or user picks one).
2. **Calibration:** video plays a few seconds; user sings a recognizable
   phrase (or just taps *Sync* at a known point, v1).
   - v1: manual — a **±30 s offset slider** with live pitch preview; the
     user slides until the reference curve lines up with what they're
     hearing. One minute, zero DSP risk.
   - v2: automatic — run the local-window matcher over a rolling 5 s
     window and report the offset with the highest sustained match
     confidence.
3. *Start singing* → live mode.

### 5.5 Octave shift

Before scoring, compute the histogram of sung-vs-reference cent
differences over the first ~10 s of voiced audio. If it's centered near
±1200 c, auto-apply a ±1 octave transpose to the reference (re-derive
`f0`, keep notes). Always expose a manual **−12 / 0 / +12 / +24** control.

---

## 6. UI (web)

Single page, three states: **Setup → Calibrate → Live**.

**Setup**
- Paste YouTube URL + pick/reference file (upload or from a local library).
- Octave control (default: auto).

**Calibrate**
- Video player (iframe) with transport controls.
- Offset slider (v1) / *Auto-sync* button (v2).
- Preview: reference pitch strip under the video, live mic pitch on top.

**Live (the money screen)**
- YouTube player (compact) with current time.
- **Pitch strip**: horizontal time axis (last ~4 s), vertical pitch
  (log scale, note names E3–C6). Reference melody drawn as a curve; the
  sung voice drawn on top, colored green/yellow/red by cents offset.
  This is the classic karaoke "pitch pipe" view and it's the whole app.
- **Cent meter**: big number (`+12 c`) with a needle.
- **Score panel**: live song score, per-note ticks (✓ / ~ / ✗), coverage %.
- End screen: score breakdown (pitch / stability / timing / coverage).

Reference editor (M3): a note-list/table over the pitch strip — click a
note to nudge it by a semitone, split/merge, mark "skip" (harmonies the
app shouldn't score).

## 7. Risks & mitigations

| Risk | Mitigation |
|---|---|
| Video buffers / seeks mid-song | Pause scoring; re-run calibration on seek |
| Speaker→mic echo | Headphones strongly recommended; target-anchored pitch (§5.3a) rejects the instrumental |
| Karaoke video (vocals removed) | Reference is the vocal target, video the instrumental; target-anchored pitch + prominent reference display |
| Harmony sections scored wrong | Note segmentation + reference editor skip-flag |
| Mobile latency (100–200 ms) | Acceptable for display; frame-based, not sample-based |
| Demucs fails on dense mixes | User can supply a vocal-only track (a-cappella) directly |
| YouTube ToS | Official iframe only; user-supplied audio files for extraction |

## 8. Milestones

- **M0 — extraction CLI** (Python): `mp3 → ref.json`, matplotlib
  pitch-curve preview. *Proves Part 1 end to end.* (1–2 days) — **done**
- **M1 — live pitch display** (web): mic → pitch detector → pitch strip with
  the reference curve, **no video**. *Proves the audio chain + feel.*
  (2–4 days) — **done** (NSDF/McLeod detector in `web/`; see its README)
- **M2 — sync + scoring**: YouTube clock, offset slider, target-anchored
  pitch (karaoke/instrumental videos), live cents meter + score.
  *The product.* (1–2 weeks)
- **M3 — polish**: auto-sync, auto octave, streaming DTW, reference
  editor, session save/share. (ongoing)

## 9. Licensing

Demucs (MIT), CREPE (MIT), pYIN (academic, freely usable), DCPE (MIT).
YouTube iframe embed is permitted API usage. No issues expected.
