// Client for a real-time karaoke session (Jackbox-style).
//
// A session is a server-authoritative state channel shared by the host (the
// singer's machine, which plays the backing track + mic) and one or more
// phone remotes. The host reconciles state into real playback; phones display
// state and send commands.

export interface SessionState {
  current: string | null;
  playing: boolean;
  queue: string[];
  restart_seq: number;
  /** Backing-track volume (0..1) — the shared session mixer. */
  volume: number;
  /** Transposition in semitones (-24..24); 0 = the artist's key. */
  octave: number;
  /** Track->song time offset in seconds (-30..30); 0 = in sync. */
  offset: number;
}

export interface SessionCallbacks {
  onState: (s: SessionState) => void;
  onOpen?: () => void;
  onClose?: () => void;
  onError?: (msg: string) => void;
}

/** Build the WebSocket URL for a session from the (http/https) server URL. */
export function sessionWsUrl(serverUrl: string, code: string): string {
  const base = serverUrl.trim().replace(/^http/i, 'ws').replace(/\/+$/, '');
  return `${base}/ws/session/${encodeURIComponent(code)}`;
}

/** A short, unambiguous code for joining a session (no 0/O, 1/I, etc.). */
export function genSessionCode(): string {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let c = '';
  for (let i = 0; i < 4; i++)
    c += chars[Math.floor(Math.random() * chars.length)];
  return c;
}

/**
 * Derive a sensible phone-join URL from the host's (HTTPS) server URL. Phones
 * join over plain HTTP (no mic, so no self-signed cert is needed): switch the
 * scheme to http and map the default HTTPS port (8443) to the default HTTP
 * port (8000). The result is editable in the QR card.
 */
export function derivePhoneUrl(serverUrl: string): string {
  return serverUrl
    .trim()
    .replace(/^https/i, 'http')
    .replace(/:8443(?=\/|$)/, ':8000');
}

export class Session {
  readonly code: string;
  private ws: WebSocket | null = null;
  private cb: SessionCallbacks;
  private _open = false;
  private _serverUrl: string | null = null;
  private _closed = false; // true only after an intentional close()
  private _reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private _reconnectAttempts = 0;

  constructor(code: string, cb: SessionCallbacks) {
    this.code = code;
    this.cb = cb;
  }

  get open(): boolean {
    return this._open;
  }

  /**
   * (Re)establish the connection. Safe to call again after a drop — it tears
   * down any stale socket and opens a fresh one. The server re-sends the
   * current session state on (re)join.
   */
  connect(serverUrl: string): void {
    this._serverUrl = serverUrl;
    this._closed = false;
    this._teardownSocket();
    this._reconnectAttempts = 0;
    this._openSocket();
  }

  /** Force a reconnect now (e.g. when the page becomes visible again). */
  reconnect(): void {
    if (this._closed || !this._serverUrl) return;
    const stale =
      this.ws !== null && this.ws.readyState !== WebSocket.OPEN;
    if (this._open && !stale) return; // healthy connection
    this._clearReconnectTimer();
    this._open = false;
    this._openSocket();
  }

  /**
   * Send a command (e.g. "queue", "play", "pause", "restart", "skip",
   * "reorder_queue", "set_volume", "set_octave", "set_offset"). `queue`
   * is the new full queue order (for reorder_queue); `songId` is the target
   * song (for queue/set); `value` is the mixer value (for set_volume /
   * set_octave / set_offset).
   */
  send(cmd: string, songId?: string, queue?: string[], value?: number): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      const msg: Record<string, unknown> = { cmd };
      if (songId) msg.songId = songId;
      if (queue) msg.queue = queue;
      if (value !== undefined) msg.value = value;
      this.ws.send(JSON.stringify(msg));
    }
  }

  /** Intentionally close; stops any automatic reconnection. */
  close(): void {
    this._closed = true;
    this._clearReconnectTimer();
    this._teardownSocket();
    this._open = false;
  }

  private _openSocket(): void {
    if (!this._serverUrl) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(sessionWsUrl(this._serverUrl, this.code));
    } catch (e) {
      this.cb.onError?.(String(e));
      this._scheduleReconnect();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this._open = true;
      this._reconnectAttempts = 0;
      this.cb.onOpen?.();
    };
    ws.onmessage = (ev) => {
      try {
        const d = JSON.parse(ev.data as string);
        if (d.type === 'state') this.cb.onState(d.state as SessionState);
      } catch {
        /* ignore malformed frames */
      }
    };
    ws.onclose = () => {
      this._open = false;
      this.cb.onClose?.();
      this._scheduleReconnect();
    };
    ws.onerror = () => {
      this.cb.onError?.('session connection failed');
    };
  }

  private _teardownSocket(): void {
    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onclose = null;
      this.ws.onerror = null;
      this.ws.close();
      this.ws = null;
    }
  }

  private _clearReconnectTimer(): void {
    if (this._reconnectTimer !== null) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
  }

  // On an unexpected close, retry with exponential backoff (1s, 2s, 4s, …
  // capped at 10s). This recovers from mobile browsers killing the socket
  // when the tab is backgrounded, and from transient network drops.
  private _scheduleReconnect(): void {
    if (this._closed || this._reconnectTimer !== null) return;
    const delay = Math.min(1000 * 2 ** this._reconnectAttempts, 10000);
    this._reconnectAttempts += 1;
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      if (!this._closed) this._openSocket();
    }, delay);
  }
}
