// AudioWorklet processor: streams mic samples to the main thread in fixed
// chunks. Loaded as a standalone module (see mic.ts) — no imports allowed.
//
// Plain JS on purpose: Vite's `?url` import emits this file verbatim (no TS
// compilation), so it must be valid browser JavaScript.

const CHUNK = 1024;

class MicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(CHUNK);
    this.pos = 0;
    this.calls = 0;
  }

  process(inputs, outputs) {
    this.calls++;
    try {
      const in0 = inputs[0];

      // Diagnostic heartbeat: confirms process() ran and the shape of the
      // mic input reaching the node.
      this.port.postMessage({
        debug: {
          calls: this.calls,
          inputs: inputs.length,
          channels: in0 ? in0.length : -1,
          samples: in0 && in0[0] ? in0[0].length : -1,
        },
      });

      const ch = in0 && in0[0];
      if (ch && ch.length > 0) {
        // Never route the mic to the speakers (feedback protection).
        if (outputs[0] && outputs[0][0]) outputs[0][0].fill(0);

        // Accumulate 128-sample render quanta until we have a full chunk.
        const take = Math.min(ch.length, CHUNK - this.pos);
        this.buf.set(ch.subarray(0, take), this.pos);
        this.pos += take;

        if (this.pos >= CHUNK) {
          const samples = this.buf.slice();
          this.port.postMessage(
            { t: this.context.currentTime, s: samples },
            [samples.buffer],
          );
          this.pos = 0;
        }
      }
    } catch (err) {
      // A throw inside process() permanently disables the node. Surface it.
      this.port.postMessage({
        debugError: String((err && err.stack) || err),
      });
    }
    return true;
  }
}

registerProcessor('karaoke-mic', MicProcessor);
