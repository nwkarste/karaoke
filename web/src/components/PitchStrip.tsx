import { useEffect, useRef } from 'react';
import type { PitchPoint } from '../live';
import {
  hzToMidiFloat,
  midiToHz,
  midiToName,
  snapPitch,
  type Reference,
  type RefNote,
} from '../reference';

interface Props {
  ref: Reference | null;
  points: PitchPoint[];
  now: number;
  running: boolean;
  countdown: number | null;
  editing: boolean;
  selected: number | null;
  lockAxis: 'none' | 'time' | 'pitch';
  onSelect: (i: number | null) => void;
  onNotesChange: (notes: RefNote[]) => void;
  onGestureEnd: () => void;
}

const PAST = 2; // seconds of history shown left of the playhead
const FUTURE = 8; // seconds shown ahead
const W = 960;
const H = 440;
const EDGE_TOL = 0.07; // seconds; hit zone for a note's left/right edge
const VERT_TOL = 1.5; // semitones; hit zone for a note's body
const MIN_DUR = 0.05; // seconds; minimum note duration

function clamp(x: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, x));
}
function clampInt(x: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, Math.round(x)));
}

/** The current view window + screen<->data transforms. */
interface View {
  t0: number;
  span: number;
  lo: number;
  hi: number;
  x: (t: number) => number;
  y: (m: number) => number;
  tInv: (px: number) => number;
  mInv: (py: number) => number;
}

function computeView(now: number, ref: Reference): View {
  const t0 = Math.max(0, now - PAST);
  const t1 = Math.min(ref.duration, Math.max(t0 + 1, now + FUTURE));
  const span = Math.max(1e-6, t1 - t0);
  const midis = ref.notes.map((n) => n.midi);
  const lo = Math.max(36, (midis.length ? Math.min(...midis) : 48) - 2);
  const hi = Math.min(96, (midis.length ? Math.max(...midis) : 72) + 2);
  return {
    t0,
    span,
    lo,
    hi,
    x: (t) => ((t - t0) / span) * W,
    y: (m) => H - ((m - lo) / (hi - lo)) * H,
    tInv: (px) => t0 + (px / W) * span,
    mInv: (py) => lo + (H - py) / H * (hi - lo),
  };
}

type Drag =
  | { kind: 'edge-left'; index: number }
  | { kind: 'edge-right'; index: number }
  | {
      kind: 'move';
      index: number;
      origStart: number;
      origEnd: number;
      origMidi: number;
      startT: number;
    };

export function PitchStrip({
  ref,
  points,
  now,
  running,
  countdown,
  editing,
  selected,
  lockAxis,
  onSelect,
  onNotesChange,
  onGestureEnd,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<Drag | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    draw(ctx, ref, points, now, running, editing, selected);
  }, [ref, points, now, running, editing, selected]);

  // Convert a mouse event to canvas-pixel coordinates (the canvas is scaled
  // by CSS, so map the client coords through the element's box).
  const toCanvas = (e: React.MouseEvent<HTMLCanvasElement>): [number, number] => {
    const canvas = canvasRef.current;
    if (!canvas) return [0, 0];
    const rect = canvas.getBoundingClientRect();
    return [
      (e.clientX - rect.left) * (W / rect.width),
      (e.clientY - rect.top) * (H / rect.height),
    ];
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!editing || !ref) return;
    const [cx, cy] = toCanvas(e);
    const view = computeView(now, ref);
    const t = view.tInv(cx);
    const m = view.mInv(cy);

    // Find the note under the cursor and which region (edge vs body).
    let hit: { index: number; region: 'edge-left' | 'edge-right' | 'move' } | null =
      null;
    for (let i = 0; i < ref.notes.length; i++) {
      const n = ref.notes[i];
      if (t < n.start - EDGE_TOL || t > n.end + EDGE_TOL) continue;
      if (Math.abs(n.midi - m) > VERT_TOL) continue;
      let region: 'edge-left' | 'edge-right' | 'move' = 'move';
      if (Math.abs(t - n.start) <= EDGE_TOL) region = 'edge-left';
      else if (Math.abs(t - n.end) <= EDGE_TOL) region = 'edge-right';
      hit = { index: i, region };
      break;
    }

    if (hit) {
      onSelect(hit.index);
      const n = ref.notes[hit.index];
      if (hit.region === 'move') {
        dragRef.current = {
          kind: 'move',
          index: hit.index,
          origStart: n.start,
          origEnd: n.end,
          origMidi: n.midi,
          startT: t,
        };
      } else {
        dragRef.current = { kind: hit.region, index: hit.index };
      }
    } else {
      // Click empty space: add a note here (snap pitch to the nearest semitone).
      const midi = clampInt(m, view.lo, view.hi);
      const note: RefNote = {
        i: ref.notes.length,
        start: clamp(t, 0, ref.duration - MIN_DUR),
        end: clamp(t + 0.5, MIN_DUR, ref.duration),
        f0: midiToHz(midi),
        midi,
        name: midiToName(midi),
      };
      onNotesChange([...ref.notes, note]);
      onSelect(ref.notes.length);
    }
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag || !ref) return;
    const [cx, cy] = toCanvas(e);
    const view = computeView(now, ref);
    const t = view.tInv(cx);
    const m = view.mInv(cy);

    const notes = ref.notes.slice();
    const n = notes[drag.index];
    if (!n) return;
    if (drag.kind === 'edge-left') {
      n.start = clamp(t, 0, n.end - MIN_DUR);
    } else if (drag.kind === 'edge-right') {
      n.end = clamp(t, n.start + MIN_DUR, ref.duration);
    } else {
      const dur = drag.origEnd - drag.origStart;
      const timeLocked = lockAxis === 'pitch';
      const pitchLocked = lockAxis === 'time';
      if (!timeLocked) {
        const newStart = clamp(drag.origStart + (t - drag.startT), 0, ref.duration - dur);
        n.start = newStart;
        n.end = newStart + dur;
      }
      if (!pitchLocked) {
        const midi = snapPitch(drag.origMidi, m, e.shiftKey, view.lo, view.hi);
        n.midi = midi;
        n.f0 = midiToHz(midi);
        n.name = midiToName(midi);
      }
    }
    onNotesChange(notes);
  };

  const endDrag = () => {
    if (dragRef.current) {
      dragRef.current = null;
      onGestureEnd();
    }
  };

  return (
    <div className="strip-wrap">
      <canvas
        ref={canvasRef}
        width={W}
        height={H}
        className="strip"
        style={{
          cursor: editing
            ? lockAxis === 'time'
              ? 'ew-resize'
              : lockAxis === 'pitch'
                ? 'ns-resize'
                : 'crosshair'
            : 'default',
        }}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={endDrag}
        onMouseLeave={endDrag}
      />
      {countdown !== null && <div className="countdown">{countdown}</div>}
    </div>
  );
}

function draw(
  ctx: CanvasRenderingContext2D,
  ref: Reference | null,
  points: PitchPoint[],
  now: number,
  running: boolean,
  editing: boolean,
  selected: number | null,
): void {
  ctx.fillStyle = '#10141b';
  ctx.fillRect(0, 0, W, H);
  if (!ref) {
    ctx.fillStyle = '#5b6472';
    ctx.font = '16px system-ui, sans-serif';
    ctx.fillText('Load a reference.json (or the demo) to begin', 24, H / 2);
    return;
  }

  const view = computeView(now, ref);
  const { x, y, t0 } = view;
  const t1 = t0 + view.span;
  const { lo, hi } = view;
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

  // Selection: outline + edge handles for the selected note (edit mode).
  if (editing && selected !== null && ref.notes[selected]) {
    const n = ref.notes[selected];
    const a = Math.max(0, x(n.start));
    const b = Math.min(W, x(n.end));
    const yy = y(n.midi);
    ctx.strokeStyle = '#f8fafc';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(a - 2, yy - 9, Math.max(1, b - a) + 4, 18);
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(a - 3, yy - 9, 6, 18);
    ctx.fillRect(b - 3, yy - 9, 6, 18);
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
