// Node-runnable tests for the LivePitch adaptive energy gate: `npm test` in web/.
import { LivePitch } from './live';

let failures = 0;
function check(cond: boolean, msg: string): void {
  if (cond) {
    console.log(`ok   ${msg}`);
  } else {
    failures++;
    console.error(`FAIL ${msg}`);
  }
}

const fs = 48000;
const chunk = 1024; // same as the worklet

function sineChunk(freq: number, amp: number, phase: number): Float32Array {
  const x = new Float32Array(chunk);
  for (let i = 0; i < chunk; i++) {
    x[i] = amp * Math.sin((2 * Math.PI * freq * (i + phase)) / fs);
  }
  return x;
}

// Feed `n` chunks of a continuous tone; return the non-null pitch points.
function feed(live: LivePitch, freq: number, amp: number, n: number) {
  const out: { t: number; f0: number }[] = [];
  let t = 0;
  let phase = 0;
  for (let k = 0; k < n; k++) {
    t += chunk / fs;
    const r = live.processChunk(t, sineChunk(freq, amp, phase));
    if (r) out.push(r);
    phase += chunk;
  }
  return out;
}

// A: a quiet tone (RMS below the absolute floor) is voiced by the detector
// but gated out by LivePitch.
{
  const live = new LivePitch(fs);
  const res = feed(live, 440, 0.005, 20); // RMS ~0.0035 < minRms 0.01
  check(res.length === 0, `quiet tone gated out (got ${res.length} points)`);
}

// B: a loud tone passes the gate with the correct pitch.
{
  const live = new LivePitch(fs);
  const res = feed(live, 440, 0.5, 20); // RMS ~0.35
  const ok = res.some((r) => Math.abs(r.f0 - 440) / 440 < 0.02);
  check(
    res.length > 0 && ok,
    `loud tone passes (got ${res.length} points, f0 ~${res.length ? res[res.length - 1].f0.toFixed(0) : 'n/a'})`,
  );
}

// C: after a loud note, a quieter note is gated by the raised peak — this is
// the "not all over the place when nobody is singing" behavior. At most the
// one transition chunk (whose 2048-sample window is still half loud) may get
// through; the rest must be gated.
{
  const live = new LivePitch(fs);
  feed(live, 440, 0.5, 20); // raise the peak to ~0.35
  const res = feed(live, 440, 0.02, 10); // RMS ~0.014 < threshold ~0.053
  check(res.length <= 2, `post-loud quiet tone gated (got ${res.length} points)`);
}

// D: a 1-frame onset spike (a high blip between two sustained 440s) is
// rejected — no point near the spike frequency should be emitted.
{
  const live = new LivePitch(fs);
  const res = [
    ...feed(live, 440, 0.5, 8),
    ...feed(live, 1000, 0.5, 1),
    ...feed(live, 440, 0.5, 8),
  ];
  const spikes = res.filter((r) => r.f0 > 900).length;
  check(spikes === 0, `onset spike rejected (got ${spikes} points >900Hz)`);
}

// D2: a 2-frame onset spike is also rejected (needs 3 frames to confirm).
{
  const live = new LivePitch(fs);
  const res = [
    ...feed(live, 440, 0.5, 8),
    ...feed(live, 1000, 0.5, 2),
    ...feed(live, 440, 0.5, 8),
  ];
  const spikes = res.filter((r) => r.f0 > 900).length;
  check(spikes === 0, `2-frame spike rejected (got ${spikes} points >900Hz)`);
}

// E: a sustained high note (a real change) is accepted after confirmation.
{
  const live = new LivePitch(fs);
  feed(live, 440, 0.5, 8); // establish 440
  const res = feed(live, 900, 0.5, 12);
  const ok = res.filter((r) => Math.abs(r.f0 - 900) / 900 < 0.1).length;
  check(ok >= 5, `sustained 900Hz note accepted (got ${ok} points near 900)`);
}

if (failures > 0) {
  // Throwing makes the runner (tsx) exit non-zero without needing Node types.
  throw new Error(`${failures} LivePitch test(s) failed`);
}
console.log('\nall LivePitch tests passed');
