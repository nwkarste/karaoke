import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getExtractJob,
  listSongs,
  submitExtractJob,
  type ExtractJob,
  type Song,
} from './api';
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
  const [ytUrl, setYtUrl] = useState('');
  const [ytJob, setYtJob] = useState<ExtractJob | null>(null);
  const sessionRef = useRef<Session | null>(null);

  // Load the song list (for names + the picker). Also called when the picker
  // opens, so a song added from another client shows up without a manual reload.
  const loadSongs = useCallback(() => {
    if (!serverUrl) return;
    listSongs(serverUrl)
      .then(setSongs)
      .catch(() => {});
  }, [serverUrl]);

  useEffect(() => {
    loadSongs();
  }, [loadSongs]);

  // Poll a YouTube extraction job while it's in progress; refresh the song
  // list when it finishes.
  useEffect(() => {
    if (!ytJob || ytJob.status === 'done' || ytJob.status === 'error') return;
    const t = setInterval(() => {
      getExtractJob(serverUrl, ytJob.id)
        .then((j) => {
          setYtJob(j);
          if (j.status === 'done') {
            listSongs(serverUrl).then(setSongs).catch(() => {});
            setYtJob(null);
            setYtUrl('');
          }
        })
        .catch(() => {});
    }, 3000);
    return () => clearInterval(t);
  }, [ytJob, serverUrl]);

  // Close the socket on unmount.
  useEffect(() => () => sessionRef.current?.close(), []);

  // Auto-join if the URL carries a ?code= param (e.g. from scanning the QR
  // code on the host page), so phones don't have to type the code.
  useEffect(() => {
    const c = new URLSearchParams(window.location.search).get('code');
    if (c) {
      setCode(c.toUpperCase());
      join(c.toUpperCase());
    }
    // join is stable for this purpose (reads serverUrl + state setters).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Mobile browsers kill the WebSocket when the tab is backgrounded and may
  // not fire `onclose` on resume. Nudge a reconnect whenever the page becomes
  // visible/focused again (a no-op if the connection is already healthy).
  useEffect(() => {
    if (!joinedCode) return;
    const nudge = () => sessionRef.current?.reconnect();
    const onVisible = () => {
      if (document.visibilityState === 'visible') nudge();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', nudge);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', nudge);
    };
  }, [joinedCode]);

  const join = (explicitCode?: string) => {
    const c = (explicitCode ?? code).trim().toUpperCase();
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

  // Drag-and-drop reordering of the queue (touch + mouse via pointer events).
  // `drag` holds the id being dragged and the live preview order (`ids`);
  // null when not dragging. The <ol> captures the pointer, so it receives all
  // move/up events even as the list reorders underneath the finger.
  const queueRef = useRef<HTMLOListElement | null>(null);
  const [drag, setDrag] = useState<{
    id: string;
    ids: string[];
    pointerId: number;
  } | null>(null);

  const onQueuePointerDown = (e: React.PointerEvent, id: string) => {
    if (!state || drag) return;
    e.preventDefault();
    queueRef.current?.setPointerCapture(e.pointerId);
    setDrag({ id, ids: [...state.queue], pointerId: e.pointerId });
  };

  const onQueuePointerMove = (e: React.PointerEvent) => {
    if (!drag) return;
    const list = queueRef.current;
    if (!list) return;
    const els = Array.from(list.querySelectorAll('li'));
    if (els.length === 0) return;
    const y = e.clientY;
    // The index the pointer is over (first item whose bottom is below y).
    let target = els.length - 1;
    for (let j = 0; j < els.length; j++) {
      const r = els[j].getBoundingClientRect();
      if (y < r.bottom) {
        target = j;
        break;
      }
    }
    setDrag((d) => {
      if (!d) return d;
      const from = d.ids.indexOf(d.id);
      if (from === -1 || from === target) return d;
      const ids = [...d.ids];
      ids.splice(from, 1);
      ids.splice(target, 0, d.id);
      return { ...d, ids };
    });
  };

  const onQueuePointerUp = () => {
    if (!drag) return;
    // Commit the new order to the server (a no-op if it didn't change).
    sessionRef.current?.send('reorder_queue', undefined, drag.ids);
    setDrag(null);
  };

  const submitYt = async () => {
    const url = ytUrl.trim();
    if (!url) return;
    setYtJob({
      id: '',
      url,
      status: 'queued',
      title: null,
      artist: null,
      song_id: null,
      error: null,
      created_at: '',
    });
    try {
      setYtJob(await submitExtractJob(serverUrl, url));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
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
          onClick={() => join()}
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
          <ol
            className="phone-queue-list"
            ref={queueRef}
            onPointerMove={onQueuePointerMove}
            onPointerUp={onQueuePointerUp}
            onPointerCancel={onQueuePointerUp}
          >
            {(drag ? drag.ids : state.queue).map((id, i) => (
              <li
                key={`${id}-${i}`}
                className={drag && drag.id === id ? 'dragging' : ''}
                onPointerDown={(e) => onQueuePointerDown(e, id)}
              >
                <span className="phone-queue-name">
                  {songName(songs, id)}
                </span>
                <button
                  className="phone-queue-remove"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => send('remove_from_queue', id)}
                  aria-label="Remove from queue"
                >
                  ×
                </button>
                <span className="phone-queue-handle">⠿</span>
              </li>
            ))}
          </ol>
        ) : (
          <div className="phone-empty">Queue is empty</div>
        )}
      </div>

      <div className="phone-add">
        <div className="phone-queue-label">Queue a song</div>
        <SongPicker
          songs={songs}
          value={pending}
          onSelect={setPending}
          onOpen={loadSongs}
        />
        <button className="phone-btn" onClick={queuePending} disabled={!pending}>
          ➕ Queue{pending ? `: ${songName(songs, pending)}` : ''}
        </button>
      </div>

      <div className="phone-add">
        <div className="phone-queue-label">Add from YouTube</div>
        <input
          className="phone-yt-input"
          type="url"
          placeholder="https://youtube.com/watch?v=…"
          value={ytUrl}
          onChange={(e) => setYtUrl(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void submitYt();
          }}
        />
        <button
          className="phone-btn"
          onClick={() => void submitYt()}
          disabled={!ytUrl.trim() || (ytJob !== null && ytJob.status !== 'error')}
        >
          ➕ Add song
        </button>
        {ytJob && (
          <div className={`phone-yt-status phone-yt-${ytJob.status}`}>
            {ytJob.status === 'queued' && '⏳ Queued…'}
            {ytJob.status === 'processing' &&
              '⏳ Downloading & extracting… (can take a few minutes)'}
            {ytJob.status === 'done' && `✅ Added ${ytJob.title ?? ''}`}
            {ytJob.status === 'error' && `❌ ${ytJob.error ?? 'failed'}`}
          </div>
        )}
      </div>
    </div>
  );
}
