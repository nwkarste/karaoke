// Wraps an HTMLAudioElement as the authoritative clock + backing track.
//
// This replaces the YouTube IFrame player for M2: the song's backing track
// (the vocals-removed instrumental, served by the karaoke server) is played
// through a plain <audio> element, and its currentTime is the song clock.
// No YouTube API, no embed — so it works from any origin (including a
// self-signed local HTTPS one) and never gets blocked.

export class AudioTrack {
  currentTime = 0;
  duration = 0;
  /** True once the source is ready to play. */
  ready = false;
  /** True while the track is being downloaded. */
  loading = false;
  playing = false;
  /** Fires when the track finishes. */
  onEnded: (() => void) | null = null;
  /** Fires if the track fails to load. */
  onError: ((msg: string) => void) | null = null;

  private el: HTMLAudioElement;
  private blobUrl: string | null = null;

  constructor() {
    this.el = new Audio();
    this.el.addEventListener('canplay', () => {
      this.ready = true;
      this.loading = false;
      if (this.el.duration > 0) this.duration = this.el.duration;
    });
    this.el.addEventListener('ended', () => this.onEnded?.());
    this.el.addEventListener('error', () => {
      this.loading = false;
      this.onError?.('could not play the backing track');
    });
    this.el.addEventListener('play', () => {
      this.playing = true;
    });
    this.el.addEventListener('pause', () => {
      this.playing = false;
    });
  }

  /**
   * Set the source (a track URL) and prepare it. The track is fetched in full
   * before playing, so a large WAV can't stall mid-file when streamed over
   * HTTP — playback runs from an in-memory blob.
   */
  load(src: string): void {
    this.ready = false;
    this.playing = false;
    this.currentTime = 0;
    this.duration = 0;
    this.loading = true;
    this.revokeBlob();
    this.el.removeAttribute('src');
    fetch(src)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.blob();
      })
      .then((blob) => {
        this.blobUrl = URL.createObjectURL(blob);
        this.el.src = this.blobUrl;
        this.el.load();
      })
      .catch((err) => {
        this.loading = false;
        this.onError?.(
          `could not load the backing track: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      });
  }

  private revokeBlob(): void {
    if (this.blobUrl) {
      URL.revokeObjectURL(this.blobUrl);
      this.blobUrl = null;
    }
  }

  /** Stop and drop the current source. */
  clear(): void {
    this.el.pause();
    this.el.removeAttribute('src');
    this.el.load();
    this.revokeBlob();
    this.ready = false;
    this.loading = false;
    this.playing = false;
    this.currentTime = 0;
    this.duration = 0;
  }

  play(): void {
    void this.el.play();
  }
  pause(): void {
    this.el.pause();
  }
  seek(t: number): void {
    try {
      this.el.currentTime = t;
    } catch {
      /* source not seekable yet */
    }
  }
  /** Refresh the clock; call from the render loop. */
  tick(): void {
    this.currentTime = this.el.currentTime;
    if (this.el.duration > 0) this.duration = this.el.duration;
  }
  dispose(): void {
    this.el.pause();
    this.el.removeAttribute('src');
    this.revokeBlob();
  }
}
