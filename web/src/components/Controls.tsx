import { useRef, useState } from 'react';
import type { Song } from '../api';
import { SongPicker } from './SongPicker';
import type { Reference } from '../reference';

interface Props {
  ref: Reference | null;
  playing: boolean;
  trackLoading: boolean;
  countdown: number | null;
  pos: number;
  onPlay: () => void;
  onStop: () => void;
  onRestart: () => void;
  onCountdownPlay: () => void;
  onSeek: (t: number) => void;
  onLoadFile: (file: File) => void;
  showDiag: boolean;
  onToggleDiag: (v: boolean) => void;
  transpose: number;
  onTranspose: (v: number) => void;
  error: string | null;
  offset: number;
  onOffset: (n: number) => void;
  volume: number;
  onVolume: (v: number) => void;
  serverUrl: string;
  onServerUrl: (s: string) => void;
  onLoadSongs: () => void;
  songs: Song[];
  serverSongId: string | null;
  onLoadSong: (id: string) => void;
  onCreateSong: (title: string, artist: string) => void;
  onDeleteSong: () => void;
  serverSongHasTrack: boolean;
  editing: boolean;
  onStartEditing: () => void;
  onStopEditing: () => void;
  sessionCode: string | null;
  sessionQueue: string[];
  sessionCurrent: string | null;
  onStartSession: () => void;
  onStopSession: () => void;
  onQueueSong: (id: string) => void;
  onSkip: () => void;
}

function fmt(t: number): string {
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function transposeLabel(semis: number): string {
  const oct = semis / 12;
  if (oct === 0) return '0';
  return `${oct > 0 ? '+' : ''}${oct} oct`;
}

export function Controls({
  ref,
  playing,
  trackLoading,
  countdown,
  pos,
  onPlay,
  onStop,
  onRestart,
  onCountdownPlay,
  onSeek,
  onLoadFile,
  showDiag,
  onToggleDiag,
  transpose,
  onTranspose,
  error,
  offset,
  onOffset,
  volume,
  onVolume,
  serverUrl,
  onServerUrl,
  onLoadSongs,
  songs,
  serverSongId,
  onLoadSong,
  onCreateSong,
  onDeleteSong,
  serverSongHasTrack,
  editing,
  onStartEditing,
  onStopEditing,
  sessionCode,
  sessionQueue,
  sessionCurrent,
  onStartSession,
  onStopSession,
  onQueueSong,
  onSkip,
}: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [showNew, setShowNew] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newArtist, setNewArtist] = useState('');
  // YouTube-style hover preview over the seek bar: the timestamp under the
  // mouse (t) and its pixel offset within the bar (x). null = not hovering.
  const [seekHover, setSeekHover] = useState<{ t: number; x: number } | null>(
    null,
  );
  const duration = ref?.duration ?? 0;
  const max = duration > 0 ? duration : 1;
  const counting = countdown !== null;
  // Show the timestamp under the mouse while hovering the seek bar.
  const handleSeekHover = (e: React.MouseEvent<HTMLInputElement>) => {
    if (!ref) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    setSeekHover({ t: frac * max, x: e.clientX - rect.left });
  };
  const handleSeekLeave = () => setSeekHover(null);
  // A local (non-server) reference can be pushed to the server as a new song.
  const canCreateSong = !!ref && serverSongId === null && !!serverUrl;
  const songName = (id: string | null): string => {
    if (!id) return '—';
    const s = songs.find((x) => x.id === id);
    if (!s) return id;
    return s.artist ? `${s.artist} — ${s.title}` : s.title;
  };
  const sessionActive = sessionCode !== null;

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
        <button
          onClick={editing ? onStopEditing : onStartEditing}
          disabled={!editing && !ref}
          title={editing ? 'Stop editing' : 'Edit the notes and lyrics'}
        >
          {editing ? '✓ Done editing' : '✎ Edit track'}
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
          Octave
          <input
            type="range"
            min={-24}
            max={24}
            step={12}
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
        <label className="offset">
          Offset
          <input
            type="number"
            step={0.1}
            value={offset}
            onChange={(e) => onOffset(parseFloat(e.target.value) || 0)}
          />
          s
        </label>
        <label className="offset">
          Vol
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={volume}
            onChange={(e) => onVolume(parseFloat(e.target.value))}
          />
          <span className="vol-val">{Math.round(volume * 100)}%</span>
        </label>
        {serverSongId !== null && (
          <span className="track-status">
            {serverSongHasTrack ? '♪ backing track loaded' : 'no backing track'}
          </span>
        )}
      </div>
      <div className="row">
        <input
          className="server-url"
          type="text"
          placeholder="Reference server URL (http://host:port)"
          value={serverUrl}
          onChange={(e) => onServerUrl(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onLoadSongs();
          }}
        />
        <button onClick={onLoadSongs} disabled={!serverUrl}>
          Load songs
        </button>
        <SongPicker
          songs={songs}
          value={sessionActive ? sessionCurrent : serverSongId}
          onSelect={sessionActive ? onQueueSong : onLoadSong}
          onOpen={onLoadSongs}
        />
        {serverSongId !== null && (
          <button
            onClick={onDeleteSong}
            disabled={playing || counting}
            title="Delete this song from the server"
          >
            🗑 Delete
          </button>
        )}
        {canCreateSong && (
          <button
            onClick={() => {
              setNewTitle('');
              setNewArtist('');
              setShowNew(true);
            }}
            disabled={playing || counting}
            title="Push this local reference to the server as a new song"
          >
            + New song
          </button>
        )}
      </div>
      <div className="row session-row">
        {sessionActive ? (
          <>
            <span className="session-code">📡 {sessionCode}</span>
            <span className="session-hint">
              Join from a phone: open this page with <code>#/phone</code>
            </span>
            {sessionQueue.length > 0 && (
              <span className="session-queue">
                Up next: {sessionQueue.map(songName).join(' · ')}
              </span>
            )}
            <button onClick={onStopSession} disabled={playing || counting}>
              Leave session
            </button>
          </>
        ) : (
          <button onClick={onStartSession} disabled={!serverUrl}>
            📡 Start session
          </button>
        )}
      </div>
      {showNew && (
        <div className="row new-song">
          <input
            className="new-song-input"
            type="text"
            placeholder="Title"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
          />
          <input
            className="new-song-input"
            type="text"
            placeholder="Artist (optional)"
            value={newArtist}
            onChange={(e) => setNewArtist(e.target.value)}
          />
          <button
            onClick={() => {
              onCreateSong(newTitle.trim(), newArtist.trim());
              setShowNew(false);
            }}
            disabled={!newTitle.trim()}
          >
            Create
          </button>
          <button onClick={() => setShowNew(false)}>Cancel</button>
        </div>
      )}
      <div className="row">
        <button
          onClick={onRestart}
          disabled={!ref || counting}
          title="Restart from the beginning"
        >
          ⏮ Restart
        </button>
        <button
          onClick={onSkip}
          disabled={!sessionActive || counting}
          title="Skip to the next queued song"
        >
          ⏭ Skip
        </button>
        <button
          className="primary"
          onClick={playing || counting ? onStop : onPlay}
          disabled={!ref || trackLoading}
        >
          {trackLoading
            ? '⏳ Loading…'
            : playing || counting
              ? '⏹ Stop'
              : '▶ Play'}
        </button>
        <button
          onClick={onCountdownPlay}
          disabled={!ref || playing || counting}
          title="Count down 3·2·1, then play from the current position"
        >
          ⏱ 3s
        </button>
        <div className="seek-wrap">
          <input
            className="seek"
            type="range"
            min={0}
            max={max}
            step={0.01}
            value={Math.min(pos, max)}
            onChange={(e) => onSeek(parseFloat(e.target.value))}
            onMouseMove={handleSeekHover}
            onMouseLeave={handleSeekLeave}
            disabled={!ref || counting}
          />
          {seekHover && (
            <div className="seek-tip" style={{ left: seekHover.x }}>
              {fmt(seekHover.t)}
            </div>
          )}
        </div>
        <span className="time">
          {fmt(pos)} / {fmt(duration)}
        </span>
      </div>
    </div>
  );
}
