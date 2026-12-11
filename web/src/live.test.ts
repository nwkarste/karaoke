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

if (failures > 0) {
  // Throwing makes the runner (tsx) exit non-zero without needing Node types.
  throw new Error(`${failures} LivePitch gate test(s) failed`);
}
console.log('\nall LivePitch gate tests passed');
