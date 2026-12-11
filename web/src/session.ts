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

export class Session {
  readonly code: string;
  private ws: WebSocket | null = null;
  private cb: SessionCallbacks;
  private _open = false;

  constructor(code: string, cb: SessionCallbacks) {
    this.code = code;
    this.cb = cb;
  }

  get open(): boolean {
    return this._open;
  }

  connect(serverUrl: string): void {
    let ws: WebSocket;
    try {
      ws = new WebSocket(sessionWsUrl(serverUrl, this.code));
    } catch (e) {
      this.cb.onError?.(String(e));
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this._open = true;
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
    };
    ws.onerror = () => {
      this.cb.onError?.('session connection failed');
    };
  }

  /** Send a command (e.g. "queue", "play", "pause", "restart", "skip"). */
  send(cmd: string, songId?: string): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(songId ? { cmd, songId } : { cmd }));
    }
  }

  close(): void {
    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onclose = null;
      this.ws.onerror = null;
      this.ws.close();
      this.ws = null;
    }
    this._open = false;
  }
}
