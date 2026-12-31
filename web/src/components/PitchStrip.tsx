import { useEffect, useMemo, useRef, useState } from 'react';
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
  selected: number[];
  lockAxis: 'none' | 'time' | 'pitch';
  onSelectionChange: (selected: number[]) => void;
  onNotesChange: (notes: RefNote[]) => void;
  onGestureEnd: () => void;
}

const PAST = 2; // seconds of history shown left of the playhead
const FUTURE = 8; // seconds shown ahead
const EDIT_SPAN = 12; // seconds shown in the scrollable edit view
const W = 960;
const H = 440;
const EDGE_TOL = 0.07; // seconds; hit zone for a note's left/right edge
const VERT_TOL = 1.5; // semitones; hit zone for a note's body
const MIN_DUR = 0.05; // seconds; minimum note duration
const MARQUEE_MIN = 4; // px; below this a marquee drag counts as a click

function clamp(x: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, x));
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

/**
 * Build a view for an explicit [t0, t0+span] window. lo/hi (the midi range)
 * are computed once per reference by the caller — not per frame.
 */
function computeViewAt(
  t0: number,
  span: number,
  lo: number,
  hi: number,
): View {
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

/** The playhead-following view (non-edit mode). */
function computeView(
  now: number,
  ref: Reference,
  lo: number,
  hi: number,
): View {
  const t0 = Math.max(0, now - PAST);
  const t1 = Math.min(ref.duration, Math.max(t0 + 1, now + FUTURE));
  const span = Math.max(1e-6, t1 - t0);
  return computeViewAt(t0, span, lo, hi);
}

interface Marquee {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * A drag transforms every selected note: the grabbed note's original values
 * seed the delta, and each selected note is moved from its own original.
 */
type Drag =
  | {
      kind: 'move';
      startT: number;
      grabbedOrigMidi: number;
      orig: Array<{ index: number; start: number; end: number; midi: number }>;
    }
  | {
      kind: 'edge';
      edge: 'left' | 'right';
      startT: number;
      orig: Array<{ index: number; start: number; end: number }>;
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
  onSelectionChange,
  onNotesChange,
  onGestureEnd,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<Drag | null>(null);
  const marqueeStartRef = useRef<{ x0: number; y0: number } | null>(null);
  const [marquee, setMarquee] = useState<Marquee | null>(null);
  // In edit mode the view is scrollable: viewT0 is the left edge of the
  // window (null outside edit mode, where the view follows the playhead).
  const [viewT0, setViewT0] = useState<number | null>(null);
  const nowRef = useRef(now);
  nowRef.current = now;

  // Reset the scroll position when entering/leaving edit mode.
  // Reset to follow-the-playhead when entering/leaving edit mode.
  useEffect(() => {
    setViewT0(null);
  }, [editing]);

  // The vertical (midi) range, computed once per reference — the playhead
  // view is rebuilt every frame, so this must not re-scan the notes then.
  const [lo, hi] = useMemo(() => {
    if (!ref) return [36, 72] as const;
    const midis = ref.notes.map((n) => n.midi);
    return [
      Math.max(36, (midis.length ? Math.min(...midis) : 48) - 2),
      Math.min(96, (midis.length ? Math.max(...midis) : 72) + 2),
    ] as const;
  }, [ref]);

  // The current view window + transforms. In both modes the view follows the
  // playhead; in edit mode a manual scroll (viewT0 set) holds the window in
  // place until the playhead catches up (see the resume effect below).
  const view = useMemo(() => {
    if (!ref) return null;
    if (editing) {
      const maxT0 = Math.max(0, ref.duration - EDIT_SPAN);
      const t0 = clamp(viewT0 ?? now - PAST, 0, maxT0);
      return computeViewAt(t0, EDIT_SPAN, lo, hi);
    }
    return computeView(now, ref, lo, hi);
  }, [ref, now, editing, viewT0, lo, hi]);

  // Scroll wheel -> horizontal scroll, in edit mode only, and only while the
  // Shift key is held. Sets a manual viewT0 (pausing the playhead-follow);
  // vertical wheel delta maps to a time shift along the (fixed-span) edit
  // window. Without Shift the wheel is left alone (normal page scroll).
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !editing || !ref) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.shiftKey) return;
      e.preventDefault();
      const dt = (e.deltaY * EDIT_SPAN) / W;
      setViewT0((prev) => {
        const maxT0 = Math.max(0, ref.duration - EDIT_SPAN);
        const base = clamp(prev ?? nowRef.current - PAST, 0, maxT0);
        return clamp(base + dt, 0, maxT0);
      });
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [editing, ref]);

  // Resume following the playhead once it has caught up to a manual scroll
  // position (the playhead is at/beyond the right edge of the window).
  useEffect(() => {
    if (!editing || viewT0 === null) return;
    if (now >= viewT0 + EDIT_SPAN) setViewT0(null);
  }, [now, editing, viewT0]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    draw(ctx, ref, view, points, now, running, editing, selected, marquee);
  }, [ref, view, points, now, running, editing, selected, marquee]);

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
    if (!editing || !ref || !view) return;
    const [cx, cy] = toCanvas(e);
    const t = view.tInv(cx);
    const m = view.mInv(cy);
    const shift = e.shiftKey;

    // Middle click: place a new note at the clicked time/pitch (one undo step).
    if (e.button === 1) {
      e.preventDefault();
      const midi = Math.round(m);
      const start = clamp(t, 0, ref.duration);
      const end = clamp(start + 0.5, 0, ref.duration);
      const note: RefNote = {
        i: ref.notes.length,
        start,
        end,
        f0: midiToHz(midi),
        midi,
        name: midiToName(midi),
      };
      onNotesChange([...ref.notes, note].sort((a, b) => a.start - b.start));
      onGestureEnd();
      return;
    }

    // Find the note under the cursor and which region (edge vs body).
    let hitIndex = -1;
    let region: 'edge-left' | 'edge-right' | 'move' = 'move';
    for (let i = 0; i < ref.notes.length; i++) {
      const n = ref.notes[i];
      if (t < n.start - EDGE_TOL || t > n.end + EDGE_TOL) continue;
      if (Math.abs(n.midi - m) > VERT_TOL) continue;
      hitIndex = i;
      if (Math.abs(t - n.start) <= EDGE_TOL) region = 'edge-left';
      else if (Math.abs(t - n.end) <= EDGE_TOL) region = 'edge-right';
      break;
    }

    // With an axis locked (X=time, Y=pitch), force a body-move and ignore
    // edge grabs — this also prevents resizing, which makes small notes
    // easier to grab by their center instead of their edges.
    if (lockAxis !== 'none') region = 'move';

    if (hitIndex >= 0) {
      // Update the selection: shift toggles, a plain click selects only this
      // note (or keeps the current selection if it's already in it).
      let sel: number[];
      if (shift) {
        sel = selected.includes(hitIndex)
          ? selected.filter((i) => i !== hitIndex)
          : [...selected, hitIndex];
      } else {
        sel = selected.includes(hitIndex) ? selected : [hitIndex];
      }
      onSelectionChange(sel);

      // Start a drag that transforms all selected notes.
      if (region === 'move') {
        dragRef.current = {
          kind: 'move',
          startT: t,
          grabbedOrigMidi: ref.notes[hitIndex].midi,
          orig: sel.map((i) => ({
            index: i,
            start: ref.notes[i].start,
            end: ref.notes[i].end,
            midi: ref.notes[i].midi,
          })),
        };
      } else {
        dragRef.current = {
          kind: 'edge',
          edge: region === 'edge-left' ? 'left' : 'right',
          startT: t,
          orig: sel.map((i) => ({
            index: i,
            start: ref.notes[i].start,
            end: ref.notes[i].end,
          })),
        };
      }
    } else {
      // Empty space: start a marquee (no note is added on a plain click).
      marqueeStartRef.current = { x0: cx, y0: cy };
      setMarquee({ x0: cx, y0: cy, x1: cx, y1: cy });
    }
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const [cx, cy] = toCanvas(e);
    // Marquee (empty-space drag): track the box.
    if (marqueeStartRef.current) {
      const s = marqueeStartRef.current;
      setMarquee({ x0: s.x0, y0: s.y0, x1: cx, y1: cy });
    }
    // Note drag: transform all selected notes.
    const drag = dragRef.current;
    if (!drag || !ref || !view) return;
    const t = view.tInv(cx);
    const m = view.mInv(cy);
    const notes = ref.notes.slice();
    if (drag.kind === 'move') {
      const dt = t - drag.startT;
      const grabbedNewMidi = snapPitch(
        drag.grabbedOrigMidi,
        m,
        e.shiftKey,
        view.lo,
        view.hi,
      );
      const dmidi = grabbedNewMidi - drag.grabbedOrigMidi;
      const timeLocked = lockAxis === 'pitch';
      const pitchLocked = lockAxis === 'time';
      for (const o of drag.orig) {
        const n = notes[o.index];
        if (!n) continue;
        if (!timeLocked) {
          const dur = o.end - o.start;
          const newStart = clamp(o.start + dt, 0, ref.duration - dur);
          n.start = newStart;
          n.end = newStart + dur;
        }
        if (!pitchLocked) {
          const midi = clamp(o.midi + dmidi, view.lo, view.hi);
          n.midi = midi;
          n.f0 = midiToHz(midi);
          n.name = midiToName(midi);
        }
      }
    } else {
      const dt = t - drag.startT;
      for (const o of drag.orig) {
        const n = notes[o.index];
        if (!n) continue;
        if (drag.edge === 'left') {
          n.start = clamp(o.start + dt, 0, o.end - MIN_DUR);
        } else {
          n.end = clamp(o.end + dt, o.start + MIN_DUR, ref.duration);
        }
      }
    }
    onNotesChange(notes);
  };

  const handleMouseUp = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const [cx, cy] = toCanvas(e);
    // Commit the marquee selection.
    if (marqueeStartRef.current && ref && view) {
      const s = marqueeStartRef.current;
      const x0 = Math.min(s.x0, cx);
      const x1 = Math.max(s.x0, cx);
      const y0 = Math.min(s.y0, cy);
      const y1 = Math.max(s.y0, cy);
      if (x1 - x0 < MARQUEE_MIN && y1 - y0 < MARQUEE_MIN) {
        // A click on empty space: clear the selection (unless shift).
        if (!e.shiftKey) onSelectionChange([]);
      } else {
        const tLo = view.tInv(x0);
        const tHi = view.tInv(x1);
        const mLo = view.mInv(y1); // bottom edge -> lower midi
        const mHi = view.mInv(y0); // top edge -> higher midi
        const inBox: number[] = [];
        for (let i = 0; i < ref.notes.length; i++) {
          const n = ref.notes[i];
          if (
            n.end >= tLo &&
            n.start <= tHi &&
            n.midi >= mLo &&
            n.midi <= mHi
          ) {
            inBox.push(i);
          }
        }
        const sel = e.shiftKey
          ? Array.from(new Set([...selected, ...inBox]))
          : inBox;
        onSelectionChange(sel);
      }
      marqueeStartRef.current = null;
      setMarquee(null);
    }
    // End the note drag.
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
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
      />
      {countdown !== null && <div className="countdown">{countdown}</div>}
    </div>
  );
}

function draw(
  ctx: CanvasRenderingContext2D,
  ref: Reference | null,
  view: View | null,
  points: PitchPoint[],
  now: number,
  running: boolean,
  editing: boolean,
  selected: number[],
  marquee: Marquee | null,
): void {
  ctx.fillStyle = '#10141b';
  ctx.fillRect(0, 0, W, H);
  if (!ref || !view) {
    ctx.fillStyle = '#5b6472';
    ctx.font = '16px system-ui, sans-serif';
    ctx.fillText('Load a reference.json (or the demo) to begin', 24, H / 2);
    return;
  }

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

  // Reference f0 curve (subtle). Start at the first even index in the
  // visible window instead of scanning all ~24k frames every draw.
  const { hop, f0 } = ref.frames;
  ctx.strokeStyle = '#334155';
  ctx.beginPath();
  let penDown = false;
  let i = Math.max(0, Math.ceil((t0 - hop) / hop));
  if (i % 2 !== 0) i++;
  for (; i < f0.length; i += 2) {
    const t = i * hop;
    if (t > t1 + hop) break;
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

  // Selection: outline + edge handles for each selected note (edit mode).
  if (editing) {
    for (const i of selected) {
      const n = ref.notes[i];
      if (!n) continue;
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
  }

  // Marquee selection box.
  if (editing && marquee) {
    const x0 = Math.min(marquee.x0, marquee.x1);
    const x1 = Math.max(marquee.x0, marquee.x1);
    const y0 = Math.min(marquee.y0, marquee.y1);
    const y1 = Math.max(marquee.y0, marquee.y1);
    ctx.fillStyle = 'rgba(248, 250, 252, 0.12)';
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
    ctx.strokeStyle = '#f8fafc';
    ctx.lineWidth = 1;
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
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

  // Playhead: always shown while running, and also while editing so you can
  // see the position (and paste notes there) while paused.
  if (running || editing) {
    ctx.strokeStyle = '#f8fafc';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x(now), 0);
    ctx.lineTo(x(now), H);
    ctx.stroke();
  }
}
