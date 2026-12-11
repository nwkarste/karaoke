import { useRef } from 'react';
import type { Reference } from '../reference';

interface Props {
  ref: Reference | null;
  playing: boolean;
  countdown: number | null;
  pos: number;
  onPlay: () => void;
  onStop: () => void;
  onRestart: () => void;
  onCountdownPlay: () => void;
  onSeek: (t: number) => void;
  onLoadFile: (file: File) => void;
  onLoadDemo: () => void;
  showDiag: boolean;
  onToggleDiag: (v: boolean) => void;
  transpose: number;
  onTranspose: (v: number) => void;
  error: string | null;
}

function fmt(t: number): string {
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function transposeLabel(semis: number): string {
  if (semis === 0) return '0';
  const mag = Math.abs(semis);
  const dir = semis > 0 ? 'up' : 'down';
  if (mag === 12) return `octave ${dir}`;
  return `${semis > 0 ? '+' : '−'}${mag}`;
}

export function Controls({
  ref,
  playing,
  countdown,
  pos,
  onPlay,
  onStop,
  onRestart,
  onCountdownPlay,
  onSeek,
  onLoadFile,
  onLoadDemo,
  showDiag,
  onToggleDiag,
  transpose,
  onTranspose,
  error,
}: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const duration = ref?.duration ?? 0;
  const max = duration > 0 ? duration : 1;
  const counting = countdown !== null;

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
        <button onClick={() => fileRef.current?.click()} disabled={playing || counting}>
          Load reference…
        </button>
        <button onClick={onLoadDemo} disabled={playing || counting}>
          Demo phrase
        </button>
        <label className="diag-toggle">
          <input
            type="checkbox"
            checked={showDiag}
            onChange={(e) => onToggleDiag(e.target.checked)}
          />
          Diagnostics
        </label>
        <label className="transpose">
          Key
          <input
            type="range"
            min={-12}
            max={12}
            step={1}
            value={transpose}
            onChange={(e) => onTranspose(parseInt(e.target.value, 10))}
          />
          <span className="transpose-val">{transposeLabel(transpose)}</span>
        </label>
        <span className="spacer" />
        <span className="ref-name">{ref ? ref.source : 'no reference'}</span>
        {error && <span className="error">{error}</span>}
      </div>
      <div className="row">
        <button
          onClick={onRestart}
          disabled={!ref || counting}
          title="Restart from the beginning"
        >
          ⏮ Restart
        </button>
        <button
          className="primary"
          onClick={playing || counting ? onStop : onPlay}
          disabled={!ref}
        >
          {playing || counting ? '⏹ Stop' : '▶ Play'}
        </button>
        <button
          onClick={onCountdownPlay}
          disabled={!ref || playing || counting}
          title="Count down 3·2·1, then play from the current position"
        >
          ⏱ 3s
        </button>
        <input
          className="seek"
          type="range"
          min={0}
          max={max}
          step={0.01}
          value={Math.min(pos, max)}
          onChange={(e) => onSeek(parseFloat(e.target.value))}
          disabled={!ref || counting}
        />
        <span className="time">
          {fmt(pos)} / {fmt(duration)}
        </span>
      </div>
    </div>
  );
}
