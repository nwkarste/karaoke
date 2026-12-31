// Jackbox-style session: the server is the source of truth; the host
// reconciles state into real playback, and controls send commands so phones
// see the change. With no session, the controls act locally (M1 mode).
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import type { Song } from '../api';
import { genSessionCode, Session, type SessionState } from '../session';

export interface SessionDeps {
  serverUrl: string;
  songs: Song[];
  /** True once the performance is complete (drives auto-advance). */
  finished: boolean;
  onError: (msg: string) => void;
  /** Load a song, awaiting its backing track (so play can start audio). */
  loadSongAsync: (id: string) => Promise<Song>;
  play: (from: number) => void | Promise<void>;
  stop: () => void;
  restart: () => void;
  /** The current song position, for play-on-state (a ref, not state). */
  posRef: RefObject<number>;
  /** The host's current mixer values — used to seed the dedup refs when a
   *  session starts, so the first state frame resyncs the host to the
   *  server's mixer instead of silently disagreeing with it. */
  volume: number;
  transpose: number;
  offset: number;
  /** Apply a session-driven mixer change to the host's local state
   *  (backing-track gain / transposed reference / time offset). */
  onVolume: (v: number) => void;
  onTranspose: (n: number) => void;
  onOffset: (n: number) => void;
}

export function useSession({
  serverUrl,
  songs,
  finished,
  onError,
  loadSongAsync,
  play,
  stop,
  restart,
  posRef,
  volume,
  transpose,
  offset,
  onVolume,
  onTranspose,
  onOffset,
}: SessionDeps) {
  const [sessionCode, setSessionCode] = useState<string | null>(null);
  const [sessionState, setSessionState] = useState<SessionState | null>(null);

  const sessionRef = useRef<Session | null>(null);
  // What the reconciler has already applied (so a re-broadcast of the same
  // state is a no-op).
  const reconCurrentRef = useRef<string | null>(null);
  const reconPlayingRef = useRef(false);
  const reconRestartRef = useRef(0);
  const reconVolumeRef = useRef(1.0);
  const reconOctaveRef = useRef(0);
  const reconOffsetRef = useRef(0);
  const loadingSongRef = useRef(false);

  // Reconcile a session state change into real playback.
  const handleSessionState = useCallback(
    (st: SessionState) => {
      setSessionState(st);
      // current -> load the song (deferring any play until it's loaded).
      if (st.current !== reconCurrentRef.current) {
        reconCurrentRef.current = st.current;
        if (st.current) {
          loadingSongRef.current = true;
          loadSongAsync(st.current)
            .catch((err) =>
              onError(err instanceof Error ? err.message : String(err)),
            )
            .then(() => {
              loadingSongRef.current = false;
              // A new current song just loaded. If the session is playing,
              // (re)start it — playingRef is often already true from the
              // previous song (a skip keeps status "playing"), so we can't
              // rely on it being false.
              if (reconPlayingRef.current) {
                void play(0);
              }
            });
        }
      }
      // playing -> play/pause.
      if (st.playing !== reconPlayingRef.current) {
        reconPlayingRef.current = st.playing;
        if (st.playing) {
          if (!loadingSongRef.current) void play(posRef.current);
          // else deferred to the loadSongAsync.then above
        } else {
          stop();
        }
      }
      // restart -> seek to start.
      if (st.restart_seq > reconRestartRef.current) {
        reconRestartRef.current = st.restart_seq;
        restart();
      }
      // volume/octave -> the shared session mixer. Apply to the host's local
      // state (backing-track gain + transposed reference) so the speakers and
      // the displayed key follow the remotes. Deduped so a re-broadcast of the
      // same value is a no-op.
      if (st.volume !== reconVolumeRef.current) {
        reconVolumeRef.current = st.volume;
        onVolume(st.volume);
      }
      if (st.octave !== reconOctaveRef.current) {
        reconOctaveRef.current = st.octave;
        onTranspose(st.octave);
      }
      if (st.offset !== reconOffsetRef.current) {
        reconOffsetRef.current = st.offset;
        onOffset(st.offset);
      }
    },
    [loadSongAsync, play, stop, restart, posRef, onError, onVolume, onTranspose, onOffset],
  );

  // The Session captures this wrapper once; it always forwards to the latest
  // reconciler (whose closures track the current ref/play/etc.).
  const handleSessionStateRef = useRef(handleSessionState);
  handleSessionStateRef.current = handleSessionState;

  const stopSession = useCallback(() => {
    sessionRef.current?.close();
    sessionRef.current = null;
    setSessionCode(null);
    setSessionState(null);
  }, []);

  const startSession = useCallback(() => {
    if (!serverUrl) return;
    stopSession();
    const code = genSessionCode();
    const s = new Session(code, {
      onState: (st) => handleSessionStateRef.current(st),
      onError: (m) => onError(m),
    });
    s.connect(serverUrl);
    sessionRef.current = s;
    setSessionCode(code);
    setSessionState(null);
    reconCurrentRef.current = null;
    reconPlayingRef.current = false;
    reconRestartRef.current = 0;
    // The server's state is the source of truth for the mixer: on join it
    // carries fresh defaults (or whatever another remote already set). Seed
    // the dedup refs with the host's current values so the first state frame
    // applies the session's mixer to the host — otherwise a host-local value
    // (e.g. a persisted 0.8 volume) would silently disagree with the
    // session's and the two mixers would drift apart.
    reconVolumeRef.current = volume;
    reconOctaveRef.current = transpose;
    reconOffsetRef.current = offset;
  }, [serverUrl, stopSession, onError, volume, transpose, offset]);

  // Close the session on unmount.
  useEffect(() => () => sessionRef.current?.close(), []);

  // The controls: send a command when a session is active, else act locally.
  const doPlay = useCallback(() => {
    if (sessionRef.current) sessionRef.current.send('play');
    else void play(posRef.current);
  }, [play, posRef]);
  const doStop = useCallback(() => {
    if (sessionRef.current) sessionRef.current.send('pause');
    else stop();
  }, [stop]);
  const doRestart = useCallback(() => {
    if (sessionRef.current) sessionRef.current.send('restart');
    else restart();
  }, [restart]);
  const doSkip = useCallback(() => {
    if (sessionRef.current) sessionRef.current.send('skip');
  }, []);
  const doQueue = useCallback((id: string) => {
    if (sessionRef.current) sessionRef.current.send('queue', id);
  }, []);

  // Mixer controls: with a session active they push to the server (so every
  // remote sees the change, and the host reconciles it back); without one they
  // act on the host locally (M1 mode). The local set is optimistic — the
  // slider follows the finger while the command round-trips, and the echoed
  // state is deduped by the reconciler above.
  const doSetVolume = useCallback(
    (v: number) => {
      onVolume(v);
      if (sessionRef.current)
        sessionRef.current.send('set_volume', undefined, undefined, v);
    },
    [onVolume],
  );
  const doSetOctave = useCallback(
    (n: number) => {
      onTranspose(n);
      if (sessionRef.current)
        sessionRef.current.send('set_octave', undefined, undefined, n);
    },
    [onTranspose],
  );
  const doSetOffset = useCallback(
    (n: number) => {
      // The offset only compensates mic-vs-track lag (-2..0s); quantize to
      // 0.1s increments, like the host's offset field (step=0.1), so the
      // optimistic local set and the server echo agree exactly.
      const q = Math.min(0, Math.max(-2, Math.round(n * 10) / 10));
      onOffset(q);
      if (sessionRef.current)
        sessionRef.current.send('set_offset', undefined, undefined, q);
    },
    [onOffset],
  );

  // Auto-advance: when a song ends with something queued, show the final
  // score briefly, then start the next song. The server's session is still
  // "playing" (the track ending only updates local state), so skip promotes
  // the next song and the reconciler starts it.
  useEffect(() => {
    if (!finished) return;
    const queue = sessionState?.queue ?? [];
    if (queue.length === 0) return;
    const timer = window.setTimeout(() => {
      doSkip();
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [finished, sessionState, doSkip]);

  // The title of the next queued song, for the end screen's "Up next" line.
  const upNextTitle = useMemo(() => {
    const q = sessionState?.queue ?? [];
    if (q.length === 0) return null;
    return songs.find((s) => s.id === q[0])?.title ?? null;
  }, [sessionState, songs]);

  return {
    sessionCode,
    sessionState,
    startSession,
    stopSession,
    doPlay,
    doStop,
    doRestart,
    doSkip,
    doQueue,
    doSetVolume,
    doSetOctave,
    doSetOffset,
    upNextTitle,
  };
}
