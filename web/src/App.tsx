import { useCallback, useEffect, useRef, useState } from 'react';
import { Controls } from './components/Controls';
import { PitchStrip } from './components/PitchStrip';
import { Readout } from './components/Readout';
import { MicCapture } from './audio/mic';
import type { PitchPoint } from './live';
import { LivePitch } from './live';
import {
  demoReference,
  loadReferenceFile,
  noteAt,
  ReferenceError,
  type Reference,
} from './reference';

const PRUNE_PAST = 4; // keep a little history beyond what the strip shows

export default function App() {
  const [ref, setRef] = useState<Reference | null>(null);
  const [running, setRunning] = useState(false);
  const [now, setNow] = useState(0);
  const [latest, setLatest] = useState<PitchPoint | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pointsRef = useRef<PitchPoint[]>([]);
  const captureRef = useRef<MicCapture | null>(null);
  const liveRef = useRef<LivePitch | null>(null);
  const rafRef = useRef(0);

  const refNote = ref ? noteAt(ref, now) : null;

  const loadRef = useCallback((r: Reference) => {
    setRef(r);
    setNow(0);
    setLatest(null);
    pointsRef.current = [];
    setError(null);
  }, []);

  const handleLoadFile = useCallback(
    async (file: File) => {
      try {
        loadRef(await loadReferenceFile(file));
      } catch (e) {
        setError(e instanceof ReferenceError ? e.message : String(e));
      }
    },
    [loadRef],
  );

  const start = useCallback(async () => {
    if (!ref) return;
    try {
      const capture = new MicCapture((chunk) => {
        const pt = liveRef.current?.processChunk(chunk.t, chunk.samples);
        if (pt) {
          pointsRef.current.push(pt);
          setLatest(pt);
        }
      });
      await capture.start();
      liveRef.current = new LivePitch(capture.sampleRate);
      captureRef.current = capture;
      pointsRef.current = [];
      setNow(0);
      setLatest(null);
      setRunning(true);

      const loop = () => {
        const cap = captureRef.current;
        if (!cap) return;
        const t = cap.time;
        setNow(t);
        const pts = pointsRef.current;
        while (pts.length && pts[0].t < t - PRUNE_PAST) pts.shift();
        rafRef.current = requestAnimationFrame(loop);
      };
      rafRef.current = requestAnimationFrame(loop);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [ref]);

  const stop = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    captureRef.current?.stop();
    captureRef.current = null;
    liveRef.current = null;
    setRunning(false);
    setLatest(null);
  }, []);

  // Stop cleanly if the component unmounts mid-session.
  useEffect(() => stop, [stop]);

  return (
    <div className="app">
      <header>
        <h1>Karaoke — live pitch</h1>
        <p className="sub">
          Sing along: the teal line is the reference melody, orange is your voice.
        </p>
      </header>
      <Controls
        ref={ref}
        running={running}
        onStart={start}
        onStop={stop}
        onLoadFile={handleLoadFile}
        onLoadDemo={() => loadRef(demoReference())}
        error={error}
      />
      <PitchStrip ref={ref} points={pointsRef.current} now={now} running={running} />
      <Readout refNote={refNote} latest={latest} now={now} />
    </div>
  );
}
