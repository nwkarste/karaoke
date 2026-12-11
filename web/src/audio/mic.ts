import processorUrl from './processor.js?url';

export interface MicChunk {
  /** AudioContext time at the end of the chunk. */
  t: number;
  samples: Float32Array;
}

/** Heartbeat posted by the worklet on every process() call. */
export interface WorkletDebug {
  calls: number;
  inputs: number;
  channels: number;
  samples: number;
  pos: number; // bytes accumulated toward the next chunk (0..CHUNK)
}

/**
 * Captures microphone audio and streams it to a callback in fixed chunks.
 * The worklet node is connected to the destination so it is rendered
 * (process() is only called on rendered nodes), but the processor fills its
 * output with silence, so nothing plays out the speakers (no feedback).
 */
export class MicCapture {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private monitorGain: GainNode | null = null;
  private node: AudioWorkletNode | null = null;
  private workletDebug: WorkletDebug | null = null;
  private workletError: string | null = null;
  private readonly onChunk: (chunk: MicChunk) => void;

  constructor(onChunk: (chunk: MicChunk) => void) {
    this.onChunk = onChunk;
  }

  get sampleRate(): number {
    return this.ctx?.sampleRate ?? 0;
  }

  get time(): number {
    return this.ctx?.currentTime ?? 0;
  }

  get state(): AudioContextState {
    return this.ctx?.state ?? 'closed';
  }

  get debug(): WorkletDebug | null {
    return this.workletDebug;
  }

  get error(): string | null {
    return this.workletError;
  }

  async start(): Promise<void> {
    // Create + resume the context FIRST, while we're still inside the user
    // gesture (the Play button click). Awaiting getUserMedia's permission
    // dialog drops us out of the gesture scope, after which some browsers
    // won't let the context run — it stays suspended and never renders its
    // nodes (so the worklet's process() is never called).
    const ctx = new AudioContext();
    await ctx.resume();

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    await ctx.audioWorklet.addModule(processorUrl);

    const source = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, 'karaoke-mic');
    node.port.onmessage = (ev: MessageEvent) => {
      const data = ev.data as {
        s?: Float32Array;
        n?: number;
        debug?: WorkletDebug;
        debugError?: string;
      };
      if (data.debugError) {
        this.workletError = data.debugError;
        return;
      }
      if (data.debug) {
        this.workletDebug = data.debug;
        return;
      }
      // Timestamp on the main thread: this.ctx.currentTime is the same clock
      // base as cap.time / the song-position clock, and this.context is not
      // available inside the worklet.
      this.onChunk({
        t: this.ctx ? this.ctx.currentTime : 0,
        samples: data.s as Float32Array,
      });
    };
    source.connect(node);
    // The node must reach the destination to be rendered; the processor
    // outputs silence, so this is inaudible.
    node.connect(ctx.destination);

    // Monitor path: source -> gain -> destination. The gain starts at 0
    // (silent) so the mic is inaudible by default; setMonitorVolume()
    // raises it when the user wants to hear themselves.
    const monitorGain = ctx.createGain();
    monitorGain.gain.value = 0;
    source.connect(monitorGain);
    monitorGain.connect(ctx.destination);

    this.ctx = ctx;
    this.stream = stream;
    this.monitorGain = monitorGain;
    this.node = node;
  }

  /**
   * Set the monitor ("hear myself") volume. 0 mutes the mic on the output;
   * 0..1 controls how loud the singer's voice is on the speakers along
   * with the backing track.
   */
  setMonitorVolume(v: number): void {
    if (this.monitorGain) {
      this.monitorGain.gain.value = Math.min(1, Math.max(0, v));
    }
  }

  stop(): void {
    this.node?.disconnect();
    this.node = null;
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
