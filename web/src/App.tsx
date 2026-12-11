import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Controls } from './components/Controls';
import { Diagnostics, type DiagnosticsData } from './components/Diagnostics';
import { EditBar } from './components/EditBar';
import { PitchStrip } from './components/PitchStrip';
import { Readout } from './components/Readout';
import { Score } from './components/Score';
import { MicCapture } from './audio/mic';
import type { PitchPoint } from './live';
import { LivePitch } from './live';
import {
  buildReference,
  demoReference,
  loadReferenceFile,
  midiToHz,
  midiToName,
  noteAt,
  ReferenceError,
  transposeRef,
  type Reference,
  type RefNote,
} from './reference';
import { computeScore, type ScoreBreakdown } from './score';
import {
  createSong,
  deleteSong,
  getSong,
  listSongs,
  saveSong,
  type Song,
} from './api';
import { matchSong, parseVideoMeta } from './match';
import {
  YouTubePlayer,
  parseYouTubeUrl,
  type MediaSpec,
  type VideoMeta,
} from './video/youtube';

const PRUNE_PAST = 4; // keep a little history beyond what the strip shows

/** Maps the mic's AudioContext clock onto song position. */
interface Clock {
  captureTime: number; // capture.time at the reference instant
  song: number; // song position at the reference instant
}

export default function App() {
  const [ref, setRef] = useState<Reference | null>(null);
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0); // current song position (seconds)
  const [countdown, setCountdown] = useState<number | null>(null);
  const [latest, setLatest] = useState<PitchPoint | null>(null);
  const [score, setScore] = useState<ScoreBreakdown | null>(null);
  const [finished, setFinished] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showDiag, setShowDiag] = useState(false);
  const [transpose, setTranspose] = useState(0); // semitone shift of the reference
  const [videoUrl, setVideoUrl] = useState('');
  const [media, setMedia] = useState<MediaSpec | null>(null);
  const [offset, setOffset] = useState(0); // t_song = t_video + offset
  const [serverUrl, setServerUrl] = useState(() => {
    try {
      const stored = localStorage.getItem('karaoke.serverUrl');
      if (stored) return stored;
    } catch {
      /* ignore */
    }
    // Served by the karaoke server (which hosts web/dist)? Default the Server
    // URL to this origin so you don't have to type it — and can't mix up
    // http/https. A stored value always wins.
    try {
      const { protocol, origin } = window.location;
      if (protocol === 'http:' || protocol === 'https:') return origin;
    } catch {
      /* ignore */
    }
    return '';
  });
  const [songs, setSongs] = useState<Song[]>([]);
  const [serverSong, setServerSong] = useState<Song | null>(null);
  // True when the current reference was auto-loaded from a video (vs a manual
  // pick) — auto-load may replace an auto-loaded ref, never a manual one.
  const [refAuto, setRefAuto] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editableNotes, setEditableNotes] = useState<RefNote[] | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [lockAxis, setLockAxis] = useState<'none' | 'time' | 'pitch'>('none');
  const [past, setPast] = useState<RefNote[][]>([]);
  const [future, setFuture] = useState<RefNote[][]>([]);

  const pointsRef = useRef<PitchPoint[]>([]);
  const scorePointsRef = useRef<PitchPoint[]>([]); // never pruned; for scoring
  const captureRef = useRef<MicCapture | null>(null);
  const liveRef = useRef<LivePitch | null>(null);
  const rafRef = useRef(0);
  const clockRef = useRef<Clock>({ captureTime: 0, song: 0 });
  const durRef = useRef(0);
  const effRefRef = useRef<Reference | null>(null);
  const offsetRef = useRef(0);
  const playingRef = useRef(false);
  const posRef = useRef(0);
  const mediaKindRef = useRef<'video' | 'playlist' | null>(null);
  const playerRef = useRef<YouTubePlayer | null>(null);
  const playerHostRef = useRef<HTMLDivElement | null>(null);
  const lastScoreAtRef = useRef(0);
  const countdownTimerRef = useRef<number | null>(null);
  const chunksRef = useRef(0);
  const levelRef = useRef(0);
  const inGestureRef = useRef(false);
  const editableNotesRef = useRef<RefNote[] | null>(null);
  const [diag, setDiag] = useState<DiagnosticsData>({
    active: false,
    chunks: 0,
    sampleRate: 0,
    state: 'closed',
    worklet: null,
    workletError: null,
    level: 0,
    last: null,
    gate: null,
  });

  // The reference as it should be sung: the loaded reference shifted by the
  // user's key transposition (e.g. -12 to sing an octave below the artist).
  const effRef = useMemo(
    () => (ref ? transposeRef(ref, transpose) : null),
    [ref, transpose],
  );

  // While editing, the note bar is a local copy (editableNotes) and the
  // reference shown/scored is rebuilt from it (frames regenerated).
  const editRef = useMemo(
    () =>
      editableNotes && effRef
        ? buildReference(
            effRef.source,
            effRef.sampleRate,
            effRef.duration,
            effRef.frames.hop,
            editableNotes,
          )
        : null,
    [editableNotes, effRef],
  );
  const activeRef = editing && editRef ? editRef : effRef;

  const refNote = activeRef ? noteAt(activeRef, pos) : null;

  useEffect(() => {
    durRef.current = activeRef?.duration ?? 0;
    effRefRef.current = activeRef;
  }, [activeRef]);

  useEffect(() => {
    offsetRef.current = offset;
  }, [offset]);

  useEffect(() => {
    playingRef.current = playing;
  }, [playing]);

  useEffect(() => {
    posRef.current = pos;
  }, [pos]);

  useEffect(() => {
    mediaKindRef.current = media?.kind ?? null;
  }, [media]);

  useEffect(() => {
    editableNotesRef.current = editableNotes;
  }, [editableNotes]);

  // Create/load the YouTube player when media is set. The video is the
  // authoritative clock for M2; the mic clock (M1) is the fallback when no
  // video is loaded.
  useEffect(() => {
    const host = playerHostRef.current;
    if (!host || !media) {
      playerRef.current?.dispose();
      playerRef.current = null;
      return;
    }
    if (playerRef.current) {
      if (media.kind === 'playlist') playerRef.current.loadPlaylist(media.id);
      else playerRef.current.loadVideo(media.id);
    } else {
      const p = new YouTubePlayer(host, media);
      p.onReady = () => {
        setPos(p.currentTime + offsetRef.current);
      };
      p.onStateChange = (s) => {
        // A playlist auto-advances to the next song; only stop (and show the
        // final score) when this is the last video in the playlist.
        if (s === 'ended' && !p.hasNextVideo()) {
          setPlaying(false);
          setFinished(true);
        }
      };
      p.onVideoChange = () => {
        // New song in the playlist: reset per-song state. The reference is
        // loaded manually, so it is left as-is.
        pointsRef.current = [];
        scorePointsRef.current = [];
        lastScoreAtRef.current = 0;
        setLatest(null);
        setScore(null);
        setFinished(false);
        setPos(offsetRef.current);
      };
      // Fuzzy-match the loaded video against the song list and auto-load a
      // matching reference.
      p.onVideoMeta = (meta) => handleVideoMetaRef.current(meta);
      playerRef.current = p;
    }
  }, [media]);

  // Dispose the player on unmount.
  useEffect(
    () => () => {
      playerRef.current?.dispose();
      playerRef.current = null;
    },
    [],
  );

  const cancelCountdown = useCallback(() => {
    if (countdownTimerRef.current !== null) {
      window.clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }
    setCountdown(null);
  }, []);

  const loadRef = useCallback(
    (r: Reference) => {
      cancelCountdown();
      setRef(r);
      setPos(0);
      setLatest(null);
      pointsRef.current = [];
      scorePointsRef.current = [];
      setScore(null);
      setFinished(false);
      setEditing(false);
      setEditableNotes(null);
      setSelected([]);
      setServerSong(null);
      setRefAuto(false);
      setError(null);
    },
    [cancelCountdown],
  );

  const handleLoadFile = useCallback(
    async (file: File) => {
      try {
        loadRef(await loadReferenceFile(file));
      } catch (e) {
        setError(e instanceof ReferenceError ? e.message : String(e));
      }
    },
    [loadRef],
  );

  const handleLoadVideo = useCallback(() => {
    const spec = parseYouTubeUrl(videoUrl);
    if (spec) {
      setMedia(spec);
      setError(null);
    } else {
      setError('That does not look like a YouTube URL or playlist');
    }
  }, [videoUrl]);

  // --- Reference server: pull a shared song library over HTTP ---
  const handleServerUrl = useCallback((url: string) => {
    setServerUrl(url);
    try {
      localStorage.setItem('karaoke.serverUrl', url);
    } catch {
      /* ignore */
    }
  }, []);

  const loadSongs = useCallback(() => {
    if (!serverUrl) return;
    listSongs(serverUrl)
      .then((list) => {
        setSongs(list);
        setError(null);
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, [serverUrl]);

  const loadSong = useCallback(
    (id: string, auto = false) => {
      getSong(serverUrl, id)
        .then((song) => {
          loadRef(song.reference);
          setServerSong(song);
          setRefAuto(auto);
          setError(null);
        })
        .catch((err) => setError(err instanceof Error ? err.message : String(err)));
    },
    [serverUrl, loadRef],
  );

  // When a video loads, fuzzy-match its title/artist against the song list
  // and auto-load a matching reference (only if one isn't already loaded).
  const handleVideoMeta = useCallback(
    (meta: VideoMeta) => {
      if (!serverUrl) return;
      // Respect a manually-loaded reference; allow replacing an auto-loaded one
      // (so a playlist / sequence of videos each loads its own reference).
      if (ref && !refAuto) return;
      const candidate = parseVideoMeta(meta.title, meta.author);
      const finish = (list: Song[]) => {
        const match = matchSong(candidate, list);
        if (match) loadSong(match.song.id, true);
      };
      if (songs.length > 0) {
        finish(songs);
      } else {
        listSongs(serverUrl)
          .then((list) => {
            setSongs(list);
            finish(list);
          })
          .catch(() => {});
      }
    },
    [serverUrl, ref, refAuto, songs, loadSong],
  );
  const handleVideoMetaRef = useRef(handleVideoMeta);
  useEffect(() => {
    handleVideoMetaRef.current = handleVideoMeta;
  }, [handleVideoMeta]);

  // Push the currently-loaded (local) reference to the server as a new song.
  const handleCreateSong = useCallback(
    (title: string, artist: string) => {
      if (!ref || !serverUrl) return;
      createSong(serverUrl, { title, artist, reference: ref })
        .then((song) => {
          setServerSong(song);
          setSongs((list) => [...list, song]);
          setError(null);
        })
        .catch((err) => setError(err instanceof Error ? err.message : String(err)));
    },
    [ref, serverUrl],
  );

  // Remove the currently-loaded server song from the database.
  const handleDeleteSong = useCallback(() => {
    if (!serverSong || !serverUrl) return;
    if (!window.confirm(`Delete "${serverSong.title}" from the server?`)) {
      return;
    }
    deleteSong(serverUrl, serverSong.id)
      .then(() => {
        setSongs((list) => list.filter((s) => s.id !== serverSong.id));
        setServerSong(null);
        setError(null);
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, [serverSong, serverUrl]);

  // --- Edit mode: locally edit the note bar, then re-export the reference ---
  const startEditing = useCallback(() => {
    if (!effRef) return;
    setEditableNotes(effRef.notes.map((n) => ({ ...n })));
    setSelected([]);
    setLockAxis('none');
    setPast([]);
    setFuture([]);
    inGestureRef.current = false;
    setEditing(true);
  }, [effRef]);

  const stopEditing = useCallback(() => {
    setEditing(false);
    setEditableNotes(null);
    setSelected([]);
    setLockAxis('none');
    setPast([]);
    setFuture([]);
    inGestureRef.current = false;
  }, []);

  const handleNotesChange = useCallback((notes: RefNote[]) => {
    // One history entry per gesture: push the pre-drag state on the first
    // change, then just update for the rest of the drag.
    const prev = editableNotesRef.current;
    if (prev && !inGestureRef.current) {
      inGestureRef.current = true;
      setPast((p) => [...p, prev]);
      setFuture([]);
    }
    setEditableNotes(notes);
  }, []);

  const handleGestureEnd = useCallback(() => {
    inGestureRef.current = false;
  }, []);

  const handleSelectionChange = useCallback((sel: number[]) => {
    setSelected(sel);
  }, []);

  const addNote = useCallback(() => {
    if (!editableNotes || !effRef) return;
    setPast((p) => [...p, editableNotes]);
    setFuture([]);
    const midi = 60; // C4 default
    const start = Math.max(0, Math.min(pos, effRef.duration - 0.05));
    const note: RefNote = {
      i: editableNotes.length,
      start,
      end: Math.min(effRef.duration, start + 0.5),
      f0: midiToHz(midi),
      midi,
      name: midiToName(midi),
    };
    setEditableNotes([...editableNotes, note]);
    setSelected([editableNotes.length]);
  }, [editableNotes, effRef, pos]);

  const deleteNote = useCallback(() => {
    if (!editableNotes || selected.length === 0) return;
    setPast((p) => [...p, editableNotes]);
    setFuture([]);
    setEditableNotes(editableNotes.filter((_, i) => !selected.includes(i)));
    setSelected([]);
  }, [editableNotes, selected]);

  const undo = useCallback(() => {
    if (past.length === 0) return;
    const prev = past[past.length - 1];
    setPast(past.slice(0, -1));
    setFuture([...future, editableNotesRef.current ?? []]);
    setEditableNotes(prev);
    setSelected([]);
  }, [past, future]);

  const redo = useCallback(() => {
    if (future.length === 0) return;
    const next = future[future.length - 1];
    setFuture(future.slice(0, -1));
    setPast([...past, editableNotesRef.current ?? []]);
    setEditableNotes(next);
    setSelected([]);
  }, [past, future]);

  // Blender-like keys while editing: X locks time, Y locks pitch,
  // Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z / Ctrl/Cmd+Y redo.
  useEffect(() => {
    if (!editing) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return; // don't hijack keys while typing
      }
      const key = e.key.toLowerCase();
      if (key === 'x') {
        setLockAxis((a) => (a === 'time' ? 'none' : 'time'));
      } else if (key === 'y') {
        setLockAxis((a) => (a === 'pitch' ? 'none' : 'pitch'));
      } else if (key === 'delete' || key === 'backspace') {
        e.preventDefault();
        deleteNote();
      } else if ((e.ctrlKey || e.metaKey) && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if ((e.ctrlKey || e.metaKey) && key === 'y') {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editing, undo, redo, deleteNote]);

  const saveReference = useCallback(() => {
    if (!editableNotes || !effRef) return;
    const out = buildReference(
      effRef.source,
      effRef.sampleRate,
      effRef.duration,
      effRef.frames.hop,
      editableNotes,
    );
    // If the reference came from the server, save it back there.
    if (serverSong && serverUrl) {
      saveSong(serverUrl, serverSong.id, {
        title: serverSong.title,
        artist: serverSong.artist,
        reference: out,
      })
        .then((song) => {
          setServerSong(song);
          setError(null);
        })
        .catch((err) => setError(err instanceof Error ? err.message : String(err)));
      return;
    }
    const text = JSON.stringify(out, null, 2);
    const suggestedName = `${effRef.source.replace(/\.\w+$/, '')}.ref.json`;

    // Prefer the File System Access API (a native "Save As" dialog). It's
    // available in Chromium; fall back to a plain download elsewhere.
    type Writable = {
      write(d: BlobPart): Promise<void>;
      close(): Promise<void>;
    };
    type FileHandle = { createWritable(): Promise<Writable> };
    type PickerWindow = Window & {
      showSaveFilePicker?: (opts: {
        suggestedName: string;
        types: Array<{ description: string; accept: Record<string, string[]> }>;
      }) => Promise<FileHandle>;
    };
    // SAFETY: showSaveFilePicker is a Chromium File System Access API not in
    // the DOM lib; we type it minimally and feature-detect before calling.
    const picker = (window as PickerWindow).showSaveFilePicker;
    if (picker) {
      picker
        .call(window, {
          suggestedName,
          types: [
            {
              description: 'Karaoke reference',
              accept: { 'application/json': ['.json'] },
            },
          ],
        })
        .then((handle) => handle.createWritable())
        .then((w) => w.write(text).then(() => w.close()))
        .catch((err) => {
          if ((err as Error)?.name !== 'AbortError') {
            setError(`Save failed: ${String(err)}`);
          }
        });
      return;
    }

    // Fallback: download to the browser's default location.
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = suggestedName;
    a.click();
    URL.revokeObjectURL(url);
  }, [editableNotes, effRef, serverSong, serverUrl]);

  // Open the mic once; reuse it across play/pause so restart is instant.
  const ensureCapture = useCallback(async (): Promise<MicCapture> => {
    if (captureRef.current) return captureRef.current;
    const capture = new MicCapture((chunk) => {
      chunksRef.current += 1;
      const s = chunk.samples;
      let e = 0;
      for (let i = 0; i < s.length; i++) e += s[i] * s[i];
      levelRef.current = Math.sqrt(e / s.length);
      const cap = captureRef.current;
      const pt = liveRef.current?.processChunk(chunk.t, s);
      if (!cap || !pt) return;
      // Song position: the video clock (M2) when a video is ready, else the
      // mic clock (M1 fallback).
      const player = playerRef.current;
      const songT = player?.ready
        ? player.currentTime + offsetRef.current
        : clockRef.current.song + (pt.t - clockRef.current.captureTime);
      const sp: PitchPoint = { t: songT, f0: pt.f0 };
      pointsRef.current.push(sp);
      scorePointsRef.current.push(sp);
      setLatest(sp);
    });
    await capture.start();
    liveRef.current = new LivePitch(capture.sampleRate);
    captureRef.current = capture;
    return capture;
  }, []);

  const startLoop = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    const loop = () => {
      if (!playingRef.current) return; // stopped (user or end of playlist)
      const cap = captureRef.current;
      if (!cap) return;
      const player = playerRef.current;
      let t: number;
      if (player?.ready) {
        player.tick();
        t = player.currentTime + offsetRef.current;
      } else {
        const clock = clockRef.current;
        t = clock.song + (cap.time - clock.captureTime);
      }
      // Throttled score update while singing; a final one at the end.
      const nowMs = performance.now();
      if (nowMs - lastScoreAtRef.current >= 250) {
        lastScoreAtRef.current = nowMs;
        const r = effRefRef.current;
        setScore(r ? computeScore(r, scorePointsRef.current) : null);
      }
      // End of a single song: the reference position is reached. A playlist
      // advances to the next song on its own, so it never ends here.
      const isPlaylist = mediaKindRef.current === 'playlist';
      if (!isPlaylist && durRef.current > 0 && t >= durRef.current) {
        const r = effRefRef.current;
        if (r) setScore(computeScore(r, scorePointsRef.current));
        setPos(durRef.current);
        setPlaying(false);
        setFinished(true);
        return;
      }
      setPos(t);
      setDiag({
        active: true,
        chunks: chunksRef.current,
        sampleRate: cap.sampleRate,
        state: cap.state,
        worklet: cap.debug,
        workletError: cap.error,
        level: levelRef.current,
        last: liveRef.current?.last ?? null,
        gate: liveRef.current
          ? { peak: liveRef.current.peak, threshold: liveRef.current.threshold }
          : null,
      });
      const pts = pointsRef.current;
      while (pts.length && pts[0].t < t - PRUNE_PAST) pts.shift();
      rafRef.current = requestAnimationFrame(loop);
    };
    rafRef.current = requestAnimationFrame(loop);
  }, []);

  const play = useCallback(
    async (from: number) => {
      if (!ref) return;
      cancelCountdown();
      try {
        const cap = await ensureCapture();
        const player = playerRef.current;
        if (player?.ready) {
          player.seek(from - offsetRef.current);
          player.play();
        } else {
          clockRef.current = { captureTime: cap.time, song: from };
        }
        setLatest(null);
        setFinished(false);
        setPlaying(true);
        // Set the ref synchronously (not just via the post-paint effect): the
        // RAF loop's first frame runs before paint, so it must already see
        // playingRef as true or it bails and never reschedules.
        playingRef.current = true;
        startLoop();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [ref, ensureCapture, startLoop, cancelCountdown],
  );

  const stop = useCallback(() => {
    cancelCountdown();
    cancelAnimationFrame(rafRef.current);
    playerRef.current?.pause();
    setPlaying(false);
    playingRef.current = false;
    // Leave the diagnostic as-is: with the RAF loop stopped it freezes on the
    // last captured values, which is what we want to read while paused.
  }, [cancelCountdown]);

  // Spacebar toggles playback (works in and out of edit mode). Reads
  // pos/playing from refs so it doesn't re-attach on every frame.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        if (playingRef.current) stop();
        else void play(posRef.current);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stop, play]);

  // Seek: jump to song position t; if playing, rebase the clock so the
  // playhead follows the slider.
  const seek = useCallback(
    (t: number) => {
      const player = playerRef.current;
      if (player?.ready) {
        player.seek(t - offsetRef.current);
      } else {
        const cap = captureRef.current;
        if (cap) clockRef.current = { captureTime: cap.time, song: t };
      }
      setPos(t);
    },
    [],
  );

  // Jump to the start, keeping the current playing/paused state (seek rebases
  // the clock when the mic is open; a running loop keeps playing, a paused
  // state stays paused). Clear the previous pass's pitch points so the strip
  // starts fresh.
  const restart = useCallback(() => {
    pointsRef.current = [];
    scorePointsRef.current = [];
    setLatest(null);
    setScore(null);
    setFinished(false);
    seek(0);
  }, [seek]);

  // Start a 3-second countdown, then play from song position `from`.
  const startCountdown = useCallback(
    (from: number) => {
      if (!ref) return;
      cancelCountdown();
      setCountdown(3);
      let count = 3;
      countdownTimerRef.current = window.setInterval(() => {
        count -= 1;
        if (count > 0) {
          setCountdown(count);
        } else {
          if (countdownTimerRef.current !== null) {
            window.clearInterval(countdownTimerRef.current);
            countdownTimerRef.current = null;
          }
          setCountdown(null);
          void play(from);
        }
      }, 1000);
    },
    [ref, cancelCountdown, play],
  );

  // Close the mic and clean up on unmount.
  useEffect(
    () => () => {
      cancelAnimationFrame(rafRef.current);
      if (countdownTimerRef.current !== null) {
        window.clearInterval(countdownTimerRef.current);
        countdownTimerRef.current = null;
      }
      captureRef.current?.stop();
      captureRef.current = null;
      liveRef.current = null;
    },
    [],
  );

  return (
    <div className="app">
      <header>
        <h1>Karaoke — live pitch</h1>
        <p className="sub">
          Sing along: the teal line is the reference melody, orange is your
          voice.
        </p>
      </header>
      <Controls
        ref={activeRef}
        playing={playing}
        countdown={countdown}
        pos={pos}
        onPlay={() => void play(pos)}
        onStop={stop}
        onRestart={restart}
        onCountdownPlay={() => startCountdown(pos)}
        onSeek={seek}
        onLoadFile={handleLoadFile}
        onLoadDemo={() => loadRef(demoReference())}
        showDiag={showDiag}
        onToggleDiag={setShowDiag}
        transpose={transpose}
        onTranspose={setTranspose}
        error={error}
        videoUrl={videoUrl}
        onVideoUrl={setVideoUrl}
        onLoadVideo={handleLoadVideo}
        offset={offset}
        onOffset={setOffset}
        serverUrl={serverUrl}
        onServerUrl={handleServerUrl}
        onLoadSongs={loadSongs}
        songs={songs}
        serverSongId={serverSong?.id ?? null}
        onLoadSong={loadSong}
        onCreateSong={handleCreateSong}
        onDeleteSong={handleDeleteSong}
        editing={editing}
        onStartEditing={startEditing}
        onStopEditing={stopEditing}
      />
      <div ref={playerHostRef} className="video" />
      <PitchStrip
        ref={activeRef}
        points={pointsRef.current}
        now={pos}
        running={playing}
        countdown={countdown}
        editing={editing}
        selected={selected}
        lockAxis={lockAxis}
        onSelectionChange={handleSelectionChange}
        onNotesChange={handleNotesChange}
        onGestureEnd={handleGestureEnd}
      />
      {editing && (
        <EditBar
          hasSelection={selected.length > 0}
          lockAxis={lockAxis}
          canUndo={past.length > 0}
          canRedo={future.length > 0}
          onUndo={undo}
          onRedo={redo}
          onDelete={deleteNote}
          onAdd={addNote}
          onSave={saveReference}
        />
      )}
      <Readout refNote={refNote} latest={latest} now={pos} />
      <Score score={score} finished={finished} />
      {showDiag && <Diagnostics d={diag} />}
    </div>
  );
}
