// AudioWorklet processor: streams mic samples to the main thread in fixed
// chunks. Loaded as a standalone module (see mic.ts) — no imports allowed.
//
// Plain JS on purpose: Vite's `?url` import emits this file verbatim (no TS
// compilation), so it must be valid browser JavaScript.
//
// Note: `this.context` is not reliably available in the worklet scope (it
// is undefined in at least Firefox), so chunks are timestamped on the main
// thread instead (see mic.ts), which uses the same clock base as the song
// position.

const CHUNK = 1024;

class MicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(CHUNK);
    this.pos = 0;
    this.calls = 0;
    this.emitted = 0; // total samples streamed (diagnostics)
  }

  process(inputs, outputs) {
    this.calls++;
    let stage = 'start';
    try {
      stage = 'read-input';
      const in0 = inputs[0];
      const ch = in0 && in0[0];

      stage = 'silence-output';
      const out = outputs[0] && outputs[0][0];
      if (out) out.fill(0);

      if (ch && ch.length > 0) {
        stage = 'accumulate';
        // Defensive element-wise copy (avoids any .set/.subarray subtlety).
        const room = CHUNK - this.pos;
        const take = ch.length < room ? ch.length : room;
        for (let i = 0; i < take; i++) {
          this.buf[this.pos + i] = ch[i];
        }
        this.pos += take;

        stage = 'emit';
        if (this.pos >= CHUNK) {
          // Send only the samples (+ a running count); the main thread
          // assigns the timestamp.
          const samples = new Float32Array(this.buf);
          this.port.postMessage({ s: samples, n: this.emitted }, [
            samples.buffer,
          ]);
          this.emitted += CHUNK;
          this.pos = 0;
        }
      }

      // Heartbeat is diagnostics-only (main thread renders it ~once a
      // second); posting every process() (~344/s) flooded the message
      // channel. Throttle to every 30th call (~11/s) — still plenty fresh.
      stage = 'heartbeat';
      if (this.calls % 30 === 0) {
        this.port.postMessage({
          debug: {
            calls: this.calls,
            inputs: inputs.length,
            channels: in0 ? in0.length : -1,
            samples: ch ? ch.length : -1,
            pos: this.pos,
          },
        });
      }
    } catch (err) {
      // A throw inside process() would otherwise be silent. Name the exact
      // stage + message so we can pinpoint the failing statement.
      this.port.postMessage({
        debugError:
          'stage=' + stage + ' :: ' + String((err && err.message) || err),
      });
    }
    return true;
  }
}

registerProcessor('karaoke-mic', MicProcessor);
