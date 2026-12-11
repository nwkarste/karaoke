import { useMemo, useRef, useState } from 'react';
import type { Song } from '../api';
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
  offset: number;
  onOffset: (n: number) => void;
  serverUrl: string;
  onServerUrl: (s: string) => void;
  onLoadSongs: () => void;
  songs: Song[];
  serverSongId: string | null;
  onLoadSong: (id: string) => void;
  onCreateSong: (title: string, artist: string) => void;
  onDeleteSong: () => void;
  serverSongHasTrack: boolean;
  onUploadTrack: (file: File) => void;
  editing: boolean;
  onStartEditing: () => void;
  onStopEditing: () => void;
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
  offset,
  onOffset,
  serverUrl,
  onServerUrl,
  onLoadSongs,
  songs,
  serverSongId,
  onLoadSong,
  onCreateSong,
  onDeleteSong,
  serverSongHasTrack,
  onUploadTrack,
  editing,
  onStartEditing,
  onStopEditing,
}: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const trackFileRef = useRef<HTMLInputElement>(null);
  const [showNew, setShowNew] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newArtist, setNewArtist] = useState('');
  const [songFilter, setSongFilter] = useState('');
  const [songSort, setSongSort] = useState<'artist' | 'title'>('artist');
  const duration = ref?.duration ?? 0;
  const max = duration > 0 ? duration : 1;
  const counting = countdown !== null;
  // A local (non-server) reference can be pushed to the server as a new song.
  const canCreateSong = !!ref && serverSongId === null && !!serverUrl;

  // The songs shown in the dropdown: filtered by the search text (title or
  // artist) and sorted by the chosen key — artist, then title (the default),
  // or title, then artist.
  const visibleSongs = useMemo(() => {
    const q = songFilter.trim().toLowerCase();
    const list = q
      ? songs.filter(
          (s) =>
            s.title.toLowerCase().includes(q) ||
            s.artist.toLowerCase().includes(q),
        )
      : songs.slice();
    list.sort((a, b) =>
      songSort === 'title'
        ? a.title.localeCompare(b.title) || a.artist.localeCompare(b.artist)
        : a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title),
    );
    return list;
  }, [songs, songFilter, songSort]);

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
          title={editing ? 'Stop editing' : 'Edit the note bar'}
        >
          {editing ? '✓ Done editing' : '✎ Edit notes'}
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
        <input
          ref={trackFileRef}
          type="file"
          accept=".wav,.mp3,audio/*"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onUploadTrack(f);
            e.target.value = '';
          }}
        />
        <button
          onClick={() => trackFileRef.current?.click()}
          disabled={!serverSongId || playing || counting}
          title="Upload a backing track (vocals-removed instrumental) for this song"
        >
          {serverSongHasTrack ? '↻ Replace track' : '⬆ Upload track'}
        </button>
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
        {songs.length > 0 && (
          <>
            <input
              className="song-filter"
              type="text"
              placeholder="Filter songs…"
              value={songFilter}
              onChange={(e) => setSongFilter(e.target.value)}
            />
            <select
              className="song-sort"
              value={songSort}
              onChange={(e) => setSongSort(e.target.value as 'artist' | 'title')}
              title="Sort the song list"
            >
              <option value="artist">Artist A–Z</option>
              <option value="title">Title A–Z</option>
            </select>
            <select
              className="song-select"
              value={serverSongId ?? ''}
              onChange={(e) => {
                const id = e.target.value;
                if (id) onLoadSong(id);
              }}
            >
              <option value="">
                {songFilter.trim()
                  ? `— ${visibleSongs.length} match${
                      visibleSongs.length === 1 ? '' : 'es'
                    } —`
                  : '— choose a song —'}
              </option>
              {visibleSongs.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.artist ? `${s.artist} — ${s.title}` : s.title}
                </option>
              ))}
            </select>
          </>
        )}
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
