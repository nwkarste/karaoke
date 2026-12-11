// YouTube IFrame Player wrapper.
//
// The video is the authoritative clock for M2: `t_song = currentTime + offset`.
// We never download or analyze the audio — playback is the official embed
// (YouTube ToS). The mic is only the source of the singer's pitch.

export type PlayerState =
  | 'unstarted'
  | 'ended'
  | 'playing'
  | 'paused'
  | 'buffering'
  | 'cued';

/** A single video or a playlist to load into the player. */
export type MediaSpec =
  | { kind: 'video'; id: string }
  | { kind: 'playlist'; id: string };

/** The title/author metadata for a loaded video. */
export interface VideoMeta {
  title: string;
  author: string;
  videoId: string;
}

/** Minimal shape of the parts of YT.Player we use (no @types/youtube). */
interface YTPlayer {
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  loadVideoById(videoId: string): void;
  loadPlaylist(list: { list: string } | string[]): void;
  getVideoData(): { video_id: string; title?: string; author?: string } | null;
  getPlaylistIndex(): number;
  getPlaylist(): string[];
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  destroy(): void;
}

const YT_STATE: Record<number, PlayerState> = {
  [-1]: 'unstarted',
  [0]: 'ended',
  [1]: 'playing',
  [2]: 'paused',
  [3]: 'buffering',
  [5]: 'cued',
};

interface YTGlobal {
  YT?: { Player: new (el: string | HTMLElement, opts: unknown) => YTPlayer };
  onYouTubeIframeAPIReady?: () => void;
}

let apiPromise: Promise<void> | null = null;

/** Load the IFrame API script once; resolve when `window.YT` is available. */
function loadApi(): Promise<void> {
  if (apiPromise) return apiPromise;
  apiPromise = new Promise((resolve) => {
    // SAFETY: `window.YT` / `onYouTubeIframeAPIReady` are installed by the
    // YouTube IFrame script we load below; they aren't in the DOM lib, so we
    // type them locally.
    const w = window as unknown as YTGlobal;
    if (w.YT?.Player) {
      resolve();
      return;
    }
    const prev = w.onYouTubeIframeAPIReady;
    w.onYouTubeIframeAPIReady = () => {
      prev?.();
      resolve();
    };
    const tag = document.createElement('script');
    tag.src = 'https://www.youtube.com/iframe_api';
    document.head.append(tag);
  });
  return apiPromise;
}

/**
 * Wraps a YouTube IFrame player. The instance is created against a host
 * element; `ready` flips true (and `onReady` fires) once the player is
 * playable. `tick()` is called from the render loop to refresh the clock.
 */
export class YouTubePlayer {
  currentTime = 0;
  duration = 0;
  state: PlayerState = 'unstarted';
  ready = false;
  /** The video currently loaded (null until the player reports one). */
  currentVideoId: string | null = null;

  onReady: (() => void) | null = null;
  onStateChange: ((s: PlayerState) => void) | null = null;
  /** Fires when the loaded video changes (e.g. the next playlist song). */
  onVideoChange: ((videoId: string) => void) | null = null;
  /** Fires when a loaded video's title/author metadata is available. */
  onVideoMeta: ((meta: VideoMeta) => void) | null = null;

  private player: YTPlayer | null = null;
  private readonly el: HTMLElement;
  private lastMetaKey: string | null = null;

  constructor(el: HTMLElement, media: MediaSpec) {
    this.el = el;
    void loadApi().then(() => {
      // SAFETY: `window.YT.Player` is guaranteed present here — `loadApi()`
      // resolves only after the IFrame script has set it.
      const w = window as unknown as YTGlobal;
      if (!w.YT || !w.YT.Player) return;
      this.player = new w.YT.Player(this.el, {
        ...(media.kind === 'playlist'
          ? { playlist: media.id }
          : { videoId: media.id }),
        events: {
          onReady: () => {
            this.ready = true;
            this.duration = this.player?.getDuration() ?? 0;
            const vid = this.player?.getVideoData()?.video_id ?? null;
            if (vid) this.currentVideoId = vid;
            this.tryEmitMeta();
            this.onReady?.();
          },
          onStateChange: (e: { data: number }) => {
            const s = YT_STATE[e.data] ?? 'unstarted';
            if (s !== this.state) {
              this.state = s;
              this.tryEmitMeta();
              this.onStateChange?.(s);
            }
          },
        },
      });
    });
  }

  /** Refresh the clock and detect video changes; call from the render loop. */
  tick(): void {
    if (!this.player) return;
    this.currentTime = this.player.getCurrentTime();
    const d = this.player.getDuration();
    if (d > 0) this.duration = d;
    const vid = this.player.getVideoData()?.video_id ?? null;
    if (vid && vid !== this.currentVideoId) {
      this.currentVideoId = vid;
      this.onVideoChange?.(vid);
    }
    this.tryEmitMeta();
  }

  play(): void {
    this.player?.playVideo();
  }
  pause(): void {
    this.player?.pauseVideo();
  }
  seek(t: number): void {
    this.player?.seekTo(t, true);
  }
  loadVideo(videoId: string): void {
    this.player?.loadVideoById(videoId);
  }
  loadPlaylist(playlistId: string): void {
    this.player?.loadPlaylist({ list: playlistId });
  }
  /** True if there is a later video in the current playlist. */
  hasNextVideo(): boolean {
    if (!this.player) return false;
    const idx = this.player.getPlaylistIndex();
    const list = this.player.getPlaylist();
    return idx >= 0 && idx < list.length - 1;
  }

  /** The title/author of the loaded video, if available. */
  getVideoMeta(): VideoMeta | null {
    const data = this.player?.getVideoData();
    if (!data?.video_id) return null;
    return {
      title: data.title ?? '',
      author: data.author ?? '',
      videoId: data.video_id,
    };
  }

  /** Fire `onVideoMeta` when a video's metadata first becomes available. */
  private tryEmitMeta(): void {
    const meta = this.getVideoMeta();
    if (!meta || !meta.title) return; // metadata not ready yet
    if (meta.videoId === this.lastMetaKey) return;
    this.lastMetaKey = meta.videoId;
    this.onVideoMeta?.(meta);
  }

  dispose(): void {
    this.player?.destroy();
    this.player = null;
    this.ready = false;
    this.currentVideoId = null;
    this.lastMetaKey = null;
  }
}

/**
 * Extract a video ID from a YouTube URL (or accept a bare ID). Returns null
 * if it doesn't look like a YouTube video.
 */
export function videoIdFromUrl(input: string): string | null {
  const s = input.trim();
  if (!s) return null;
  // Bare 11-char ID.
  if (/^[a-zA-Z0-9_-]{11}$/.test(s)) return s;
  try {
    const u = new URL(s);
    const host = u.hostname.replace(/^www\./, '');
    if (host === 'youtu.be') {
      const id = u.pathname.slice(1);
      return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (host === 'youtube.com') {
      if (u.pathname.startsWith('/embed/')) {
        const id = u.pathname.slice('/embed/'.length);
        return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
      }
      if (u.pathname.startsWith('/v/')) {
        const id = u.pathname.slice('/v/'.length);
        return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
      }
      const v = u.searchParams.get('v');
      if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Parse a YouTube URL (or bare ID) into a media spec: a single video or a
 * playlist. A `list=` param (e.g. /playlist?list=PL… or watch?v=…&list=PL…)
 * makes it a playlist. Returns null if it doesn't look like a YouTube video
 * or playlist.
 */
export function parseYouTubeUrl(input: string): MediaSpec | null {
  const s = input.trim();
  if (!s) return null;
  // Bare 11-char video ID.
  if (/^[a-zA-Z0-9_-]{11}$/.test(s)) return { kind: 'video', id: s };
  try {
    const u = new URL(s);
    const host = u.hostname.replace(/^www\./, '');
    const list = u.searchParams.get('list');
    if (host === 'youtube.com') {
      // A playlist param means the user wants the playlist (from the start).
      if (list && /^[a-zA-Z0-9_-]+$/.test(list)) {
        return { kind: 'playlist', id: list };
      }
      const vid = videoIdFromUrl(s);
      if (vid) return { kind: 'video', id: vid };
    } else if (host === 'youtu.be') {
      const vid = videoIdFromUrl(s);
      if (vid) return { kind: 'video', id: vid };
    }
  } catch {
    return null;
  }
  return null;
}
