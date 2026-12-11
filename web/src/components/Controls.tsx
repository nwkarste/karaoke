import { useRef } from 'react';
import type { Reference } from '../reference';

interface Props {
  ref: Reference | null;
  playing: boolean;
  pos: number;
  onPlay: () => void;
  onStop: () => void;
  onRestart: () => void;
  onSeek: (t: number) => void;
  onLoadFile: (file: File) => void;
  onLoadDemo: () => void;
  error: string | null;
}

function fmt(t: number): string {
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export function Controls({
  ref,
  playing,
  pos,
  onPlay,
  onStop,
  onRestart,
  onSeek,
  onLoadFile,
  onLoadDemo,
  error,
}: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const duration = ref?.duration ?? 0;
  const max = duration > 0 ? duration : 1;

  return (
    <div className="controls">
      <div className="row">
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onLoadFile(f);
            e.target.value = '';
          }}
        />
        <button onClick={() => fileRef.current?.click()} disabled={playing}>
          Load reference…
        </button>
        <button onClick={onLoadDemo} disabled={playing}>
          Demo phrase
        </button>
        <span className="spacer" />
        <span className="ref-name">{ref ? ref.source : 'no reference'}</span>
        {error && <span className="error">{error}</span>}
      </div>
      <div className="row">
        <button onClick={onRestart} disabled={!ref} title="Restart from the beginning">
          ⏮ Restart
        </button>
        <button className="primary" onClick={playing ? onStop : onPlay} disabled={!ref}>
          {playing ? '⏹ Stop' : '▶ Play'}
        </button>
        <input
          className="seek"
          type="range"
          min={0}
          max={max}
          step={0.01}
          value={Math.min(pos, max)}
          onChange={(e) => onSeek(parseFloat(e.target.value))}
          disabled={!ref}
        />
        <span className="time">
          {fmt(pos)} / {fmt(duration)}
        </span>
      </div>
    </div>
  );
}
