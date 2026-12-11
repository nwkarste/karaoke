import { useEffect, useRef, useState } from 'react';
import { listSongs, type Song } from './api';
import { Session, type SessionState } from './session';
import { SongPicker } from './components/SongPicker';

function songName(songs: Song[], id: string | null): string {
  if (!id) return '— no song —';
  const s = songs.find((x) => x.id === id);
  if (!s) return id;
  return s.artist ? `${s.artist} — ${s.title}` : s.title;
}

/**
 * The Jackbox-style phone remote. A separate, mobile-friendly UI that joins a
 * karaoke session by code. It shares the song library (same lookup) and can
 * queue songs and control playback (play/pause, restart, skip) on the host.
 */
export function PhoneApp() {
  const serverUrl =
    localStorage.getItem('karaoke.serverUrl') || window.location.origin;
  const [code, setCode] = useState('');
  const [joinedCode, setJoinedCode] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [state, setState] = useState<SessionState | null>(null);
  const [songs, setSongs] = useState<Song[]>([]);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sessionRef = useRef<Session | null>(null);

  // Load the song list (for names + the picker).
  useEffect(() => {
    if (!serverUrl) return;
    let alive = true;
    listSongs(serverUrl)
      .then((s) => {
        if (alive) setSongs(s);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [serverUrl]);

  // Close the socket on unmount.
  useEffect(() => () => sessionRef.current?.close(), []);

  const join = () => {
    const c = code.trim().toUpperCase();
    if (!c) return;
    sessionRef.current?.close();
    const s = new Session(c, {
      onState: (st) => setState(st),
      onOpen: () => {
        setConnected(true);
        setError(null);
      },
      onClose: () => setConnected(false),
      onError: (m) => setError(m),
    });
    sessionRef.current = s;
    s.connect(serverUrl);
    setJoinedCode(c);
    setState(null);
  };

  const leave = () => {
    sessionRef.current?.close();
    sessionRef.current = null;
    setJoinedCode(null);
    setConnected(false);
    setState(null);
    setPending(null);
  };

  const send = (cmd: string, songId?: string) =>
    sessionRef.current?.send(cmd, songId);

  const queuePending = () => {
    if (pending) send('queue', pending);
  };

  // Join screen.
  if (!joinedCode) {
    return (
      <div className="phone phone-join">
        <h1>🎤 Karaoke</h1>
        <p className="phone-sub">
          Join the session to queue songs and control playback.
        </p>
        <input
          className="phone-code"
          type="text"
          maxLength={6}
          autoCapitalize="characters"
          autoCorrect="off"
          placeholder="CODE"
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
          onKeyDown={(e) => {
            if (e.key === 'Enter') join();
          }}
        />
        <button
          className="phone-btn primary"
          onClick={join}
          disabled={!code.trim()}
        >
          Join
        </button>
        {error && <div className="phone-error">{error}</div>}
        <div className="phone-server">Server: {serverUrl}</div>
      </div>
    );
  }

  // Connected screen.
  const isPlaying = state?.playing ?? false;
  return (
    <div className="phone">
      <div className="phone-header">
        <span className="phone-session">Session {joinedCode}</span>
        <span className={`phone-dot ${connected ? 'on' : 'off'}`}>
          {connected ? 'connected' : 'reconnecting…'}
        </span>
        <button className="phone-btn" onClick={leave}>
          Leave
        </button>
      </div>

      <div className="phone-current">
        <div className="phone-current-label">Now playing</div>
        <div className="phone-current-song">
          {songName(songs, state?.current ?? null)}
        </div>
        <div className={`phone-state ${isPlaying ? 'playing' : 'paused'}`}>
          {isPlaying ? '▶ playing' : '⏸ paused'}
        </div>
      </div>

      <div className="phone-controls">
        <button
          className="phone-btn primary"
          onClick={() => send(isPlaying ? 'pause' : 'play')}
        >
          {isPlaying ? '⏸ Pause' : '▶ Play'}
        </button>
        <button className="phone-btn" onClick={() => send('restart')}>
          ⏮ Restart
        </button>
        <button className="phone-btn" onClick={() => send('skip')}>
          ⏭ Skip
        </button>
      </div>

      <div className="phone-queue">
        <div className="phone-queue-label">Up next</div>
        {state && state.queue.length > 0 ? (
          <ol className="phone-queue-list">
            {state.queue.map((id, i) => (
              <li key={`${id}-${i}`}>{songName(songs, id)}</li>
            ))}
          </ol>
        ) : (
          <div className="phone-empty">Queue is empty</div>
        )}
      </div>

      <div className="phone-add">
        <div className="phone-queue-label">Queue a song</div>
        <SongPicker songs={songs} value={pending} onSelect={setPending} />
        <button className="phone-btn" onClick={queuePending} disabled={!pending}>
          ➕ Queue{pending ? `: ${songName(songs, pending)}` : ''}
        </button>
      </div>
    </div>
  );
}
