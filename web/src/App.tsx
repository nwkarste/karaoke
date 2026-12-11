import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Controls } from './components/Controls';
import { Diagnostics, type DiagnosticsData } from './components/Diagnostics';
import { EditBar } from './components/EditBar';
import { QrCode } from './components/QrCode';
import { PitchStrip } from './components/PitchStrip';
import { Readout } from './components/Readout';
import { Score } from './components/Score';
import { MicCapture } from './audio/mic';
import type { PitchPoint } from './live';
import { LivePitch } from './live';
import { noteAt, transposeRef, type Reference } from './reference';
import { computeScore, type ScoreBreakdown } from './score';
import {
  createSong,
  deleteSong,
  getSong,
  listSongs,
  trackUrl,
  type Song,
  type LyricLine,
} from './api';
import { useEditMode } from './hooks/useEditMode';
import { AudioTrack } from './audio/track';
import { useLyricsHighlight } from './hooks/useLyricsHighlight';
import { useSession } from './hooks/useSession';
import { useYouTubeJobs } from './hooks/useYouTubeJobs';
import { derivePhoneUrl } from './session';

const PRUNE_PAST = 4; // keep a little history beyond what the strip shows

/** Maps the mic's AudioContext clock onto song position. */
interface Clock {
  captureTime: number; // capture.time at the reference instant
  song: number; // song position at the reference instant
}

export default function App() {
  const [ref, setRef] = useState<Reference | null>(null);
  const [playing, setPlaying] = useState(false);
  const [trackLoading, setTrackLoading] = useState(false);
  const [pos, setPos] = useState(0); // current song position (seconds)
  const [countdown, setCountdown] = useState<number | null>(null);
  const [latest, setLatest] = useState<PitchPoint | null>(null);
  const [score, setScore] = useState<ScoreBreakdown | null>(null);
  const [finished, setFinished] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showDiag, setShowDiag] = useState(false);
  // Mic monitor volume (0..1); 0 = silent, >0 = hear yourself on speakers.
  const [monitorVolume, setMonitorVolume] = useState(0);
  const [transpose, setTranspose] = useState(0); // semitone shift of the reference
  const [offset, setOffset] = useState(0); // t_song = t_track + offset
  // Backing-track volume (0..1), remembered across sessions.
  const [volume, setVolume] = useState(() => {
    try {
      const stored = localStorage.getItem('karaoke.volume');
      if (stored !== null) return Math.min(1, Math.max(0, parseFloat(stored) || 1));
    } catch {
      /* ignore */
    }
    return 1;
  });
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
  // The URL phones scan to join: plain HTTP (no mic, so no cert). Defaults to
  // a derivation of the server URL; editable in the QR card.
  const [phoneBaseUrl, setPhoneBaseUrl] = useState(() =>
    derivePhoneUrl(serverUrl),
  );
  const [songs, setSongs] = useState<Song[]>([]);
  const [serverSong, setServerSong] = useState<Song | null>(null);
  const [lyrics, setLyrics] = useState<LyricLine[] | null>(null);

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
  // Bumped on every play/stop so a Play that's waiting for a track to load can
  // tell it was cancelled (Stop was pressed) and bail.
  const playTokenRef = useRef(0);
  const posRef = useRef(0);
  const trackRef = useRef<AudioTrack | null>(null);
  const lastScoreAtRef = useRef(0);
  // The last computed score, persisted so the diagnostics line stays on screen
  // between the (throttled) recalculations.
  const lastScoreDiagRef = useRef<ScoreBreakdown | null>(null);
  const countdownTimerRef = useRef<number | null>(null);
  const chunksRef = useRef(0);
  const levelRef = useRef(0);
  const lyricsRef = useRef<HTMLDivElement | null>(null);
  // Mirrors showDiag for the RAF loop (a stable closure can't see state
  // updates); setDiag is gated on it so a hidden diagnostics panel doesn't
  // force a full re-render every frame.
  const showDiagRef = useRef(false);
  showDiagRef.current = showDiag;
  // The loaded reference, in a ref so stable callbacks (play) always read
  // the current value instead of a stale closure.
  const refRef = useRef<Reference | null>(null);
  refRef.current = ref;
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
    score: null,
  });

  // The reference as it should be sung: the loaded reference shifted by the
  // user's key transposition (e.g. -12 to sing an octave below the artist).
  const effRef = useMemo(
    () => (ref ? transposeRef(ref, transpose) : null),
    [ref, transpose],
  );

  // --- Edit mode: state + note/lyric editing + save live in useEditMode.
  const {
    editing,
    editableLyrics,
    selectedLyrics,
    setSelectedLyrics,
    lyricShift,
    setLyricShift,
    lyricFind,
    setLyricFind,
    lyricReplace,
    setLyricReplace,
    editTitle,
    setEditTitle,
    editArtist,
    setEditArtist,
    selected,
    lockAxis,
    noteClipboard,
    isDirty,
    past,
    future,
    editRef,
    startEditing,
    stopEditing,
    handleNotesChange,
    handleGestureEnd,
    copyNotes,
    pasteNotes,
    handleSelectionChange,
    updateLyricLine,
    deleteLyricLine,
    addLyricLine,
    toggleLyricSelect,
    shiftSelectedLyrics,
    replaceLyricText,
    addNote,
    deleteNote,
    undo,
    redo,
    saveReference,
  } = useEditMode({
    ref,
    transpose,
    pos,
    lyrics,
    serverSong,
    serverUrl,
    setRef,
    setLyrics,
    setSongs,
    setServerSong,
    setError: (m: string | null) => (m ? setError(m) : setError(null)),
  });

  // The reference shown/scored in edit mode: the edited notes, with the
  // octave slider applied for display. Save always operates on the canonical
  // (untransposed) notes — the display transform never leaks into the file.
  const activeRef = editing && editRef ? transposeRef(editRef, transpose) : effRef;

  const refNote = activeRef ? noteAt(activeRef, pos) : null;

  // The lyrics list currently on screen: the editable copy in edit mode, the
  // loaded lyrics otherwise. The highlight + auto-scroll track this, so editing
  // a line's timing moves the highlight with it.
  const displayLyrics = useMemo<LyricLine[]>(
    () => (editing ? editableLyrics ?? [] : lyrics ?? []),
    [editing, editableLyrics, lyrics],
  );

  // Lyrics highlight (current line, amber-arrow index) + auto-scroll.
  const { currentLyricIdx, markedLyricIdx } = useLyricsHighlight(
    displayLyrics,
    pos,
    lyricsRef,
  );

  // The performance is complete once the playhead passes the later of the last
  // note's end and the last lyric's end. The final score is shown at that point
  // (not when the backing track ends, which can be earlier or later).
  const performanceEnd = useMemo(() => {
    const noteEnd =
      ref && ref.notes.length > 0 ? Math.max(...ref.notes.map((n) => n.end)) : 0;
    const lyricEnd =
      lyrics && lyrics.length > 0 ? Math.max(...lyrics.map((l) => l.end)) : 0;
    return Math.max(noteEnd, lyricEnd);
  }, [ref, lyrics]);

  // Finalize the score once the performance is complete, capped at the track
  // duration (a note/lyric can't be timestamped beyond the track, and the
  // playhead can't reach it). The track-ending handler remains as a fallback.
  useEffect(() => {
    const trackDur = trackRef.current?.duration ?? 0;
    const end =
      trackDur > 0 ? Math.min(performanceEnd, trackDur) : performanceEnd;
    if (end > 0 && pos >= end && !finished) {
      setFinished(true);
    }
  }, [pos, performanceEnd, finished]);

  // Compute the FINAL score in one place — when `finished` flips to true — so
  // it's the same no matter which path ended the song (the RAF loop's
  // end-of-song check, the performanceEnd effect, or the track's onEnded).
  // Without this, a song ended by the latter two keeps the last *throttled*
  // score (up to 250 ms stale), which can be 0 if that throttle ran before
  // enough points had accumulated — the intermittent 0 timing/pitch scores.
  useEffect(() => {
    if (!finished) return;
    const r = effRefRef.current;
    if (r) setScore(computeScore(r, scorePointsRef.current));
  }, [finished]);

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

  // Route the mic to the speakers at the chosen volume. The capture may not
  // exist yet (mic not started), so this is a no-op until the first Play;
  // the capture's default gain is 0 (silent).
  useEffect(() => {
    captureRef.current?.setMonitorVolume(monitorVolume);
  }, [monitorVolume]);

  // Create the audio track (the authoritative clock + backing track) once.
  // The mic clock (M1) is the fallback when no track is loaded/ready.
  useEffect(() => {
    const track = new AudioTrack();
    track.onEnded = () => {
      setPlaying(false);
      setFinished(true);
    };
    track.onError = (msg) => setError(msg);
    trackRef.current = track;
    return () => {
      track.dispose();
      trackRef.current = null;
    };
  }, []);

  // Apply the backing-track volume to the (single) track and remember it.
  useEffect(() => {
    const track = trackRef.current;
    if (track) track.volume = volume;
    try {
      localStorage.setItem('karaoke.volume', String(volume));
    } catch {
      /* ignore */
    }
  }, [volume]);

  // Load (or clear) the backing track for a song, resolving once it's ready.
  // Awaiting this (in loadSongAsync) is what lets the first Play start audio
  // instead of hitting a track that hasn't been loaded yet.
  const loadTrackFor = useCallback(
    (song: Song | null): Promise<void> => {
      const track = trackRef.current;
      if (!track) return Promise.resolve();
      if (song?.has_track && serverUrl) {
        track.load(trackUrl(serverUrl, song.id));
        return track.whenReady().catch(() => {
          /* load errors surface via track.onError */
        });
      }
      track.clear();
      return Promise.resolve();
    },
    [serverUrl],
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
      // Stop the running loop so it can't keep advancing pos from the previous
      // song's track/mic clock while the new song's track loads — that stale
      // pos could trip the performanceEnd check and flash the final score.
      cancelAnimationFrame(rafRef.current);
      playingRef.current = false;
      setPlaying(false);
      setRef(r);
      setPos(0);
      setLatest(null);
      pointsRef.current = [];
      scorePointsRef.current = [];
      setScore(null);
      lastScoreDiagRef.current = null;
      setFinished(false);
      // Exiting edit mode (clears the local note/lyric copies + history).
      stopEditing();
      setServerSong(null);
      setLyrics(null);
      setError(null);
      void loadTrackFor(null);
    },
    [cancelCountdown, loadTrackFor],
  );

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

  // YouTube -> reference extraction (same as the phone remote), tucked at the
  // bottom of the page so it's out of the way during a session. (Defined
  // after loadSongs, which it uses to refresh the list on job completion.)
  // setError is wrapped in a stable callback: the hook's polling effect
  // depends on these, and a fresh closure per render would re-arm the
  // interval on every App render.
  const setErrorStable = useCallback((msg: string) => setError(msg), []);
  const { ytUrl, setYtUrl, ytJobs, submitYt } = useYouTubeJobs(
    serverUrl,
    loadSongs,
    setErrorStable,
  );

  const loadSong = useCallback(
    (id: string) => {
      getSong(serverUrl, id)
        .then((song) => {
          loadRef(song.reference);
          setServerSong(song);
          setLyrics(song.lyrics);
          setError(null);
          void loadTrackFor(song);
        })
        .catch((err) => setError(err instanceof Error ? err.message : String(err)));
    },
    [serverUrl, loadRef, loadTrackFor],
  );

  // Like loadSong, but returns a promise (so a session can defer a play until
  // the song is loaded). Awaits the backing track so the caller can play it.
  const loadSongAsync = useCallback(
    (id: string) =>
      getSong(serverUrl, id).then(async (song) => {
        loadRef(song.reference);
        setServerSong(song);
        setLyrics(song.lyrics);
        setError(null);
        await loadTrackFor(song);
        return song;
      }),
    [serverUrl, loadRef, loadTrackFor],
  );

  // Push the currently-loaded (local) reference to the server as a new song.
  const handleCreateSong = useCallback(
    (title: string, artist: string) => {
      if (!ref || !serverUrl) return;
      createSong(serverUrl, { title, artist, reference: ref })
        .then((song) => {
          setServerSong(song);
          setSongs((list) => [...list, song]);
          setError(null);
          void loadTrackFor(song);
        })
        .catch((err) => setError(err instanceof Error ? err.message : String(err)));
    },
    [ref, serverUrl, loadTrackFor],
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
        void loadTrackFor(null);
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, [serverSong, serverUrl, loadTrackFor]);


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
      const track = trackRef.current;
      const songT = track?.ready
        ? track.currentTime + offsetRef.current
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
      const track = trackRef.current;
      let t: number;
      if (track?.ready) {
        track.tick();
        t = track.currentTime + offsetRef.current;
      } else {
        const clock = clockRef.current;
        t = clock.song + (cap.time - clock.captureTime);
      }
      // Throttled score update while singing; a final one at the end. The
      // result is kept in lastScoreDiagRef so the diagnostics line persists
      // between recalculations (not just on the single throttled frame).
      const nowMs = performance.now();
      if (nowMs - lastScoreAtRef.current >= 250) {
        lastScoreAtRef.current = nowMs;
        const r = effRefRef.current;
        const sc = r ? computeScore(r, scorePointsRef.current) : null;
        setScore(sc);
        lastScoreDiagRef.current = sc;
      }
      // End of the song: the reference position is reached.
      if (durRef.current > 0 && t >= durRef.current) {
        const r = effRefRef.current;
        if (r) setScore(computeScore(r, scorePointsRef.current));
        setPos(durRef.current);
        setPlaying(false);
        setFinished(true);
        return;
      }
      setPos(t);
      // Only publish diagnostics while the panel is open — a fresh object
      // every frame would re-render the whole tree for nothing otherwise.
      if (showDiagRef.current) {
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
          score: lastScoreDiagRef.current
            ? { ...lastScoreDiagRef.current, points: scorePointsRef.current.length, pos: t }
            : null,
        });
      }
      const pts = pointsRef.current;
      while (pts.length && pts[0].t < t - PRUNE_PAST) pts.shift();
      rafRef.current = requestAnimationFrame(loop);
    };
    rafRef.current = requestAnimationFrame(loop);
  }, []);

  const play = useCallback(
    async (from: number) => {
      if (!refRef.current) return;
      cancelCountdown();
      const token = ++playTokenRef.current;
      try {
        const cap = await ensureCapture();
        const track = trackRef.current;
        if (track) {
          // Wait for the backing track to finish downloading so the first
          // Play actually plays audio (not a silent mic-clock fallback).
          setTrackLoading(true);
          await track.whenReady();
          setTrackLoading(false);
          if (playTokenRef.current !== token) return; // stopped while loading
          track.seek(from - offsetRef.current);
          track.play();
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
        if (playTokenRef.current === token) {
          setTrackLoading(false);
          setError(e instanceof Error ? e.message : String(e));
        }
      }
    },
    [ensureCapture, startLoop, cancelCountdown],
  );

  const stop = useCallback(() => {
    playTokenRef.current++; // cancel a Play that's waiting for a track to load
    cancelCountdown();
    cancelAnimationFrame(rafRef.current);
    trackRef.current?.pause();
    setTrackLoading(false);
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
      const track = trackRef.current;
      if (track?.ready) {
        track.seek(t - offsetRef.current);
      } else {
        const cap = captureRef.current;
        if (cap) clockRef.current = { captureTime: cap.time, song: t };
      }
      setPos(t);
    },
    [],
  );

  // Jump to the start. If the song has finished, restart means play it again
  // from the beginning; otherwise keep the current playing/paused state (seek
  // rebases the clock when the mic is open; a running loop keeps playing, a
  // paused state stays paused). Clears the previous pass's pitch points so the
  // strip starts fresh.
  const restart = useCallback(() => {
    pointsRef.current = [];
    scorePointsRef.current = [];
    setLatest(null);
    setScore(null);
    lastScoreDiagRef.current = null;
    const wasFinished = finished;
    setFinished(false);
    if (wasFinished) {
      // Reset pos to 0 in the same batch as setFinished(false): otherwise the
      // performanceEnd effect re-runs (finished changed) while pos is still at
      // the end, and re-latches finished=true before play(0) can seek to 0.
      setPos(0);
      void play(0);
    } else {
      seek(0);
    }
  }, [seek, play, finished]);

  // --- Jackbox-style session: the server is the source of truth; the host
  // reconciles state into real playback, and controls send commands so phones
  // see the change. With no session, controls act locally (M1 mode).
  // State + reconciler live in useSession.
  const {
    sessionCode,
    sessionState,
    startSession,
    stopSession,
    doPlay,
    doStop,
    doRestart,
    doSkip,
    doQueue,
    upNextTitle,
  } = useSession({
    serverUrl,
    songs,
    finished,
    onError: setErrorStable,
    loadSongAsync,
    play,
    stop,
    restart,
    posRef,
  });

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
      {sessionCode && phoneBaseUrl.trim() && (
        <div className="session-qr">
          <QrCode
            value={`${phoneBaseUrl.replace(/\/+$/, '')}/?code=${sessionCode}#/phone`}
            size={104}
            title="Scan to join from a phone"
          />
          <input
            className="session-qr-url"
            type="text"
            value={phoneBaseUrl}
            onChange={(e) => setPhoneBaseUrl(e.target.value)}
            title="Phone join URL (plain HTTP — phones don't use the mic/cert)"
          />
        </div>
      )}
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
        trackLoading={trackLoading}
        countdown={countdown}
        pos={pos}
        onPlay={doPlay}
        onStop={doStop}
        onRestart={doRestart}
        onSkip={doSkip}
        onCountdownPlay={() => startCountdown(pos)}
        onSeek={seek}
        showDiag={showDiag}
        onToggleDiag={setShowDiag}
        monitorVolume={monitorVolume}
        onMonitorVolume={setMonitorVolume}
        transpose={transpose}
        onTranspose={setTranspose}
        error={error}
        offset={offset}
        onOffset={setOffset}
        volume={volume}
        onVolume={setVolume}
        serverUrl={serverUrl}
        onServerUrl={handleServerUrl}
        onLoadSongs={loadSongs}
        songs={songs}
        serverSongId={serverSong?.id ?? null}
        onLoadSong={loadSong}
        onQueueSong={doQueue}
        sessionCode={sessionCode}
        sessionQueue={sessionState?.queue ?? []}
        sessionCurrent={sessionState?.current ?? null}
        onStartSession={startSession}
        onStopSession={stopSession}
        onCreateSong={handleCreateSong}
        onDeleteSong={handleDeleteSong}
        serverSongHasTrack={serverSong?.has_track ?? false}
        editing={editing}
        onStartEditing={startEditing}
        onStopEditing={stopEditing}
      />
      <div className="strip-score-wrap">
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
        {/* The final score floats over the notes; the live score stays in flow. */}
        {finished && <Score score={score} finished={finished} upNext={upNextTitle} />}
      </div>
      {/* Timestamped lyrics — editable in edit mode, read-only otherwise */}
      {editing ? (
        <div className="lyrics-edit">
          <div className="lyrics-edit-tools">
            <button
              className="lyrics-edit-tool"
              onClick={() =>
                setSelectedLyrics((editableLyrics ?? []).map((_, i) => i))
              }
            >
              Select all
            </button>
            <button
              className="lyrics-edit-tool"
              onClick={() => setSelectedLyrics([])}
            >
              Clear
            </button>
            <span className="lyrics-edit-tools-label">
              Shift {selectedLyrics.length} selected by
            </span>
            <input
              className="lyrics-edit-shift"
              type="number"
              step="0.1"
              value={lyricShift}
              onChange={(e) => setLyricShift(parseFloat(e.target.value) || 0)}
            />
            <button
              className="lyrics-edit-apply"
              onClick={() => shiftSelectedLyrics(lyricShift)}
              disabled={selectedLyrics.length === 0}
            >
              Shift
            </button>
            <span className="lyrics-edit-tools-label">Find/replace:</span>
            <input
              className="lyrics-edit-find"
              type="text"
              placeholder="find…"
              value={lyricFind}
              onChange={(e) => setLyricFind(e.target.value)}
            />
            <input
              className="lyrics-edit-replace"
              type="text"
              placeholder="replace with…"
              value={lyricReplace}
              onChange={(e) => setLyricReplace(e.target.value)}
            />
            <button
              className="lyrics-edit-apply"
              onClick={() => replaceLyricText(lyricFind, lyricReplace)}
              disabled={!lyricFind}
            >
              Replace all
            </button>
          </div>
          {(editableLyrics ?? []).map((line, i) => (
            <div
              key={i}
              className={
                'lyrics-edit-row' +
                (i === currentLyricIdx ? ' current' : '') +
                (i < currentLyricIdx ? ' past' : '') +
                (selectedLyrics.includes(i) ? ' selected' : '')
              }
            >
              <input
                type="checkbox"
                className="lyrics-edit-check"
                checked={selectedLyrics.includes(i)}
                onChange={() => toggleLyricSelect(i)}
              />
              <input
                className="lyrics-edit-time"
                type="number"
                step="0.1"
                min="0"
                value={line.start}
                onChange={(e) =>
                  updateLyricLine(i, 'start', parseFloat(e.target.value) || 0)
                }
              />
              <input
                className="lyrics-edit-time"
                type="number"
                step="0.1"
                min="0"
                value={line.end}
                onChange={(e) =>
                  updateLyricLine(i, 'end', parseFloat(e.target.value) || 0)
                }
              />
              <input
                className="lyrics-edit-text"
                type="text"
                value={line.text}
                placeholder="lyric text…"
                onChange={(e) => updateLyricLine(i, 'text', e.target.value)}
              />
              <button
                className="lyrics-edit-findbtn"
                onClick={() => setLyricFind(line.text)}
                title="Copy this line's text to Find"
              >
                🔍
              </button>
              <button
                className="lyrics-edit-del"
                onClick={() => deleteLyricLine(i)}
                title="Delete this line"
              >
                🗑
              </button>
            </div>
          ))}
          <button className="lyrics-edit-add" onClick={addLyricLine}>
            + Add line
          </button>
        </div>
      ) : (
        lyrics &&
          lyrics.length > 0 && (
            <div className="lyrics" ref={lyricsRef}>
              {displayLyrics.map((line, i) => (
                <div
                  key={i}
                  className={
                    'lyrics-line' +
                    (i === currentLyricIdx ? ' current' : '') +
                    (i < currentLyricIdx ? ' past' : '') +
                    (i === markedLyricIdx ? ' indicator' : '')
                  }
                >
                  {line.text}
                </div>
              ))}
            </div>
          )
      )}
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
          onCopy={copyNotes}
          onPaste={pasteNotes}
          canCopy={selected.length > 0}
          canPaste={noteClipboard !== null && noteClipboard.length > 0}
          onSave={saveReference}
          onDone={stopEditing}
          dirty={isDirty}
          title={editTitle}
          artist={editArtist}
          onTitleChange={setEditTitle}
          onArtistChange={setEditArtist}
        />
      )}
      <Readout refNote={refNote} latest={latest} now={pos} />
      {!finished && <Score score={score} finished={finished} upNext={upNextTitle} />}
      {showDiag && <Diagnostics d={diag} />}
      <div className="yt-add">
        <input
          className="yt-input"
          type="url"
          placeholder="Add a song from YouTube (https://youtube.com/watch?v=…)"
          value={ytUrl}
          onChange={(e) => setYtUrl(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void submitYt();
          }}
        />
        <button
          className="yt-add-btn"
          onClick={() => void submitYt()}
          disabled={!ytUrl.trim()}
        >
          ➕ Add song
        </button>
        {ytJobs.length > 0 && (
          <div className="yt-jobs">
            {ytJobs.map((j) => (
              <span key={j.id || j.url} className={`yt-status yt-${j.status}`}>
                {j.status === 'queued' && '⏳ Queued…'}
                {j.status === 'processing' &&
                  `⏳ ${j.title ?? 'Downloading & extracting…'}`}
                {j.status === 'done' && `✅ Added ${j.title ?? ''}`}
                {j.status === 'error' && `❌ ${j.error ?? 'failed'}`}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
