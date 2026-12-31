// The playback engine: mic capture, the backing-track (authoritative clock),
// the RAF loop that advances pos + throttles scoring, and play/stop/seek/
// restart/countdown. All of the hot-path state and refs live here so App only
// re-renders for UI state. Song *loading* stays in App; it calls
// resetForNewSong() (clear playback state) and loadTrackFor(song) (load the
// backing track) from this hook.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AudioTrack } from '../audio/track';
import { MicCapture } from '../audio/mic';
import type { DiagnosticsData } from '../components/Diagnostics';
import type { PitchPoint } from '../live';
import { LivePitch } from '../live';
import type { Reference } from '../reference';
import { computeScore, type ScoreBreakdown } from '../score';
import type { LyricLine, Song } from '../api';
import { trackUrl } from '../api';

const PRUNE_PAST = 4; // keep a little history beyond what the strip shows

/** Maps the mic's AudioContext clock onto song position. */
interface Clock {
  captureTime: number; // capture.time at the reference instant
  song: number; // song position at the reference instant
}

interface PlaybackDeps {
  // The loaded reference (play guard + performance-end timing).
  ref: Reference | null;
  // The transposed + edit-adjusted reference (scoring + duration), as a
  // getter: it's derived in App from the edit hook's output, which itself
  // depends on this hook's pos — a getter over a ref breaks that cycle.
  getActiveRef: () => Reference | null;
  lyrics: LyricLine[] | null;
  serverUrl: string;
  offset: number; // t_song = t_track + offset
  monitorVolume: number;
  showDiag: boolean;
  volume: number;
  // Surfaces backing-track load/decode errors to App's error banner.
  onError: (msg: string) => void;
}

export function usePlayback({
  ref,
  getActiveRef,
  lyrics,
  serverUrl,
  offset,
  monitorVolume,
  showDiag,
  volume,
  onError,
}: PlaybackDeps) {
  const [playing, setPlaying] = useState(false);
  const [trackLoading, setTrackLoading] = useState(false);
  const [pos, setPos] = useState(0); // current song position (seconds)
  const [countdown, setCountdown] = useState<number | null>(null);
  const [latest, setLatest] = useState<PitchPoint | null>(null);
  const [score, setScore] = useState<ScoreBreakdown | null>(null);
  const [finished, setFinished] = useState(false);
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
  // Mirrors showDiag for the RAF loop (a stable closure can't see state
  // updates); setDiag is gated on it so a hidden diagnostics panel doesn't
  // force a full re-render every frame.
  const showDiagRef = useRef(false);
  showDiagRef.current = showDiag;
  // The loaded reference, in a ref so the play guard always reads the current
  // value instead of a stale closure.
  const refRef = useRef<Reference | null>(null);
  refRef.current = ref;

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

  // Runs after every render (cheap: two ref writes) so the RAF loop always
  // scores against the current transposed/edit-adjusted reference.
  useEffect(() => {
    const r = getActiveRef();
    durRef.current = r?.duration ?? 0;
    effRefRef.current = r;
  });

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
    track.onError = (msg) => onError(msg);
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

  // Clear the playback state when a new song is loaded (called from App's
  // loadRef). Stops the running loop so it can't keep advancing pos from the
  // previous song's track/mic clock while the new song's track loads — that
  // stale pos could trip the performanceEnd check and flash the final score.
  const resetForNewSong = useCallback(() => {
    cancelCountdown();
    cancelAnimationFrame(rafRef.current);
    playingRef.current = false;
    setPlaying(false);
    setPos(0);
    setLatest(null);
    pointsRef.current = [];
    scorePointsRef.current = [];
    setScore(null);
    lastScoreDiagRef.current = null;
    setFinished(false);
  }, [cancelCountdown]);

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
      // One splice instead of repeated shift() (each shift is an O(n)
      // memmove of the whole array, once per dropped point, every frame).
      let stale = 0;
      while (stale < pts.length && pts[stale].t < t - PRUNE_PAST) stale++;
      if (stale > 0) pts.splice(0, stale);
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
          onError(e instanceof Error ? e.message : String(e));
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
  // playhead follows the slider. A rewind drops the sung line (and the
  // points behind it, for scoring) drawn after the new position, so the
  // strip reflects only the pass so far.
  const seek = useCallback(
    (t: number) => {
      const rewinding = t < posRef.current;
      const track = trackRef.current;
      if (track?.ready) {
        track.seek(t - offsetRef.current);
      } else {
        const cap = captureRef.current;
        if (cap) clockRef.current = { captureTime: cap.time, song: t };
      }
      if (rewinding) {
        pointsRef.current = pointsRef.current.filter((p) => p.t <= t);
        scorePointsRef.current = scorePointsRef.current.filter((p) => p.t <= t);
        setLatest(null);
        lastScoreDiagRef.current = null;
        if (finished) setFinished(false);
      }
      setPos(t);
    },
    [finished],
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

  // Start a 3-second countdown, then play from song position `from`.
  const startCountdown = useCallback(
    (from: number) => {
      if (!refRef.current) return;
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
    [cancelCountdown, play],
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

  return {
    playing,
    trackLoading,
    pos,
    countdown,
    latest,
    score,
    finished,
    diag,
    pointsRef,
    posRef,
    play,
    stop,
    seek,
    restart,
    startCountdown,
    loadTrackFor,
    resetForNewSong,
  };
}
