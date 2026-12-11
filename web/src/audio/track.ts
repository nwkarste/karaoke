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
  playing = false;
  /** Fires when the track finishes. */
  onEnded: (() => void) | null = null;

  private el: HTMLAudioElement;

  constructor() {
    this.el = new Audio();
    this.el.addEventListener('canplay', () => {
      this.ready = true;
      if (this.el.duration > 0) this.duration = this.el.duration;
    });
    this.el.addEventListener('ended', () => this.onEnded?.());
    this.el.addEventListener('play', () => {
      this.playing = true;
    });
    this.el.addEventListener('pause', () => {
      this.playing = false;
    });
  }

  /** Set the source (a track URL) and prepare it. */
  load(src: string): void {
    this.ready = false;
    this.playing = false;
    this.currentTime = 0;
    this.duration = 0;
    this.el.src = src;
    this.el.load();
  }

  /** Stop and drop the current source. */
  clear(): void {
    this.el.pause();
    this.el.removeAttribute('src');
    this.el.load();
    this.ready = false;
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
  }
}
