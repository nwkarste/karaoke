import { useEffect, useRef } from 'react';
import type { PitchPoint } from '../live';
import { hzToMidiFloat, type Reference } from '../reference';

interface Props {
  ref: Reference | null;
  points: PitchPoint[];
  now: number;
  running: boolean;
  countdown: number | null;
}

const PAST = 2; // seconds of history shown left of the playhead
const FUTURE = 8; // seconds shown ahead

export function PitchStrip({ ref, points, now, running, countdown }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    draw(ctx, canvas.width, canvas.height, ref, points, now, running);
  }, [ref, points, now, running]);

  return (
    <div className="strip-wrap">
      <canvas ref={canvasRef} width={960} height={440} className="strip" />
      {countdown !== null && <div className="countdown">{countdown}</div>}
    </div>
  );
}

function draw(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  ref: Reference | null,
  points: PitchPoint[],
  now: number,
  running: boolean,
): void {
  ctx.fillStyle = '#10141b';
  ctx.fillRect(0, 0, W, H);
  if (!ref) {
    ctx.fillStyle = '#5b6472';
    ctx.font = '16px system-ui, sans-serif';
    ctx.fillText('Load a reference.json (or the demo) to begin', 24, H / 2);
    return;
  }

  const t0 = Math.max(0, now - PAST);
  const t1 = Math.min(ref.duration, Math.max(t0 + 1, now + FUTURE));
  const span = t1 - t0;
  const x = (t: number): number => ((t - t0) / span) * W;

  const midis = ref.notes.map((n) => n.midi);
  const lo = Math.max(36, (midis.length ? Math.min(...midis) : 48) - 2);
  const hi = Math.min(96, (midis.length ? Math.max(...midis) : 72) + 2);
  const y = (m: number): number => H - ((m - lo) / (hi - lo)) * H;
  const yHz = (hz: number): number => y(hzToMidiFloat(hz));

  // Grid: vertical every 2 s, horizontal every 4 semitones.
  ctx.strokeStyle = '#1c232e';
  ctx.lineWidth = 1;
  ctx.fillStyle = '#4b5563';
  ctx.font = '11px system-ui, sans-serif';
  for (let t = Math.ceil(t0 / 2) * 2; t <= t1; t += 2) {
    ctx.beginPath();
    ctx.moveTo(x(t), 0);
    ctx.lineTo(x(t), H);
    ctx.stroke();
    ctx.fillText(`${t.toFixed(0)}s`, x(t) + 3, H - 6);
  }
  for (let m = Math.ceil(lo / 4) * 4; m <= hi; m += 4) {
    ctx.beginPath();
    ctx.moveTo(0, y(m));
    ctx.lineTo(W, y(m));
    ctx.stroke();
  }

  // Reference f0 curve (subtle).
  const { hop, f0 } = ref.frames;
  ctx.strokeStyle = '#334155';
  ctx.beginPath();
  let penDown = false;
  for (let i = 0; i < f0.length; i += 2) {
    const t = i * hop;
    if (t < t0 - hop || t > t1 + hop) continue;
    if (f0[i] > 0) {
      if (!penDown) {
        ctx.moveTo(x(t), yHz(f0[i]));
        penDown = true;
      } else {
        ctx.lineTo(x(t), yHz(f0[i]));
      }
    } else {
      penDown = false;
    }
  }
  ctx.stroke();

  // Reference notes: bright segments with labels.
  for (const n of ref.notes) {
    if (n.end < t0 || n.start > t1) continue;
    const a = Math.max(0, x(n.start));
    const b = Math.min(W, x(n.end));
    const yy = y(n.midi);
    ctx.strokeStyle = '#2dd4bf';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(a, yy);
    ctx.lineTo(b, yy);
    ctx.stroke();
    ctx.fillStyle = '#94a3b8';
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillText(n.name, Math.max(2, a + 4), yy - 6);
  }

  // Sung pitch: live line.
  if (points.length > 1) {
    ctx.strokeStyle = '#fb923c';
    ctx.lineWidth = 2;
    ctx.beginPath();
    let started = false;
    for (const p of points) {
      if (p.t < t0 - 0.5 || p.t > t1 + 0.5) continue;
      const px = x(p.t);
      const py = Math.max(0, Math.min(H, yHz(p.f0)));
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.stroke();
  }

  // Playhead.
  if (running) {
    ctx.strokeStyle = '#f8fafc';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x(now), 0);
    ctx.lineTo(x(now), H);
    ctx.stroke();
  }
}
