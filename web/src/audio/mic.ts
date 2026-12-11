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
    // The node must reach the destination to be rendered. The processor
    // outputs silence by default (gain=0); setMonitorVolume() raises the
    // gain inside the worklet so the singer can hear themselves. Doing the
    // gain inside the worklet (rather than a separate GainNode) avoids
    // adding extra nodes to the AudioContext graph, which would increase
    // per-callback processing time and lag the pitch detection.
    node.connect(ctx.destination);

    this.ctx = ctx;
    this.stream = stream;
    this.node = node;
  }

  /**
   * Set the monitor ("hear myself") volume. 0 mutes the mic on the output;
   * 0..1 controls how loud the singer's voice is on the speakers along
   * with the backing track. The gain is applied inside the worklet (not a
   * separate GainNode) to avoid extra graph processing lag.
   */
  setMonitorVolume(v: number): void {
    if (this.node) {
      this.node.port.postMessage(Math.min(1, Math.max(0, v)));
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
