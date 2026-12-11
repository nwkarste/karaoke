import { useRef } from 'react';
import type { Reference } from '../reference';

interface Props {
  ref: Reference | null;
  running: boolean;
  onStart: () => void;
  onStop: () => void;
  onLoadFile: (file: File) => void;
  onLoadDemo: () => void;
  error: string | null;
}

export function Controls({ ref, running, onStart, onStop, onLoadFile, onLoadDemo, error }: Props) {
  const fileRef = useRef<HTMLInputElement>(null);

  return (
    <div className="controls">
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
      <button onClick={() => fileRef.current?.click()} disabled={running}>
        Load reference…
      </button>
      <button onClick={onLoadDemo} disabled={running}>
        Demo phrase
      </button>
      <span className="spacer" />
      <span className="ref-name">{ref ? ref.source : 'no reference'}</span>
      {running ? (
        <button className="primary" onClick={onStop}>
          Stop
        </button>
      ) : (
        <button className="primary" onClick={onStart} disabled={!ref}>
          Start mic
        </button>
      )}
      {error && <span className="error">{error}</span>}
    </div>
  );
}
