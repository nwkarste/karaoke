import processorUrl from './processor.js?url';

export interface MicChunk {
  /** AudioContext time at the end of the chunk. */
  t: number;
  samples: Float32Array;
}

/**
 * Captures microphone audio and streams it to a callback in fixed chunks.
 * The mic is never routed to the speakers (feedback protection).
 */
export class MicCapture {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;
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

  async start(): Promise<void> {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    const ctx = new AudioContext();
    await ctx.resume();
    await ctx.audioWorklet.addModule(processorUrl);

    const source = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, 'karaoke-mic');
    node.port.onmessage = (ev: MessageEvent) => {
      const data = ev.data as { t: number; s: Float32Array };
      this.onChunk({ t: data.t, samples: data.s });
    };
    source.connect(node);

    this.ctx = ctx;
    this.stream = stream;
    this.node = node;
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
