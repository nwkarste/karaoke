// AudioWorklet processor: streams mic samples to the main thread in fixed
// chunks. Loaded as a standalone module (see mic.ts) — no imports allowed.
//
// Plain JS on purpose: Vite's `?url` import emits this file verbatim (no TS
// compilation), so it must be valid browser JavaScript.

const CHUNK = 1024;

class MicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.carry = new Float32Array(0);
    this.calls = 0;
  }

  process(inputs, outputs) {
    this.calls++;
    // Diagnostic heartbeat: report that process() ran and the shape of the
    // input, so the main thread can tell (a) the node is being rendered vs.
    // (b) it is rendered but the mic isn't reaching it (empty inputs).
    const in0 = inputs[0];
    this.port.postMessage({
      debug: {
        calls: this.calls,
        inputs: inputs.length,
        channels: in0 ? in0.length : -1,
        samples: in0 && in0[0] ? in0[0].length : -1,
      },
    });

    // inputs[i] is per-input; inputs[i][j] is the Float32Array of channel j.
    const ch = inputs[0]?.[0];
    if (!ch || ch.length === 0) return true;

    // Never route the mic to the speakers (feedback).
    outputs[0][0].fill(0);

    // Accumulate samples until we have a full chunk.
    const need = CHUNK - this.carry.length;
    const take = Math.min(need, ch.length);
    if (take < CHUNK) {
      const next = new Float32Array(CHUNK);
      next.set(this.carry, 0);
      next.set(ch.subarray(0, take), this.carry.length);
      this.carry = next;
    } else {
      this.carry = ch.slice(0, CHUNK);
    }

    if (this.carry.length === CHUNK) {
      const samples = this.carry.slice();
      this.port.postMessage({ t: this.context.currentTime, s: samples }, [
        samples.buffer,
      ]);
      this.carry = new Float32Array(0);
    }
    return true;
  }
}

registerProcessor('karaoke-mic', MicProcessor);
