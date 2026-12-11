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
}: SessionDeps) {
  const [sessionCode, setSessionCode] = useState<string | null>(null);
  const [sessionState, setSessionState] = useState<SessionState | null>(null);

  const sessionRef = useRef<Session | null>(null);
  // What the reconciler has already applied (so a re-broadcast of the same
  // state is a no-op).
  const reconCurrentRef = useRef<string | null>(null);
  const reconPlayingRef = useRef(false);
  const reconRestartRef = useRef(0);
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
    },
    [loadSongAsync, play, stop, restart, posRef, onError],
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
  }, [serverUrl, stopSession, onError]);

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
    upNextTitle,
  };
}
