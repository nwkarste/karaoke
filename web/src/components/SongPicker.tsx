import { useEffect, useMemo, useRef, useState } from 'react';
import type { Song } from '../api';

interface Props {
  songs: Song[];
  /** The currently-loaded song id (or null). */
  value: string | null;
  onSelect: (id: string) => void;
  /** Called when the panel opens (so the parent can refresh the list). */
  onOpen?: () => void;
}

function songLabel(s: Song): string {
  return s.artist ? `${s.artist} — ${s.title}` : s.title;
}

/**
 * A searchable song picker. The closed state is a single button showing the
 * current selection; clicking it opens a panel with a filter box up top and
 * the filtered, sorted song list below. Replaces the old always-visible
 * filter input + native <select>.
 */
export function SongPicker({ songs, value, onSelect, onOpen }: Props) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const [sort, setSort] = useState<'artist' | 'title'>('artist');
  const rootRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);

  const selected = songs.find((s) => s.id === value) ?? null;
  const label = selected ? songLabel(selected) : '— choose a song —';

  // The list shown in the panel: filtered by the search text (title or
  // artist), then sorted by the chosen key.
  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const list = q
      ? songs.filter(
          (s) =>
            s.title.toLowerCase().includes(q) ||
            s.artist.toLowerCase().includes(q),
        )
      : songs.slice();
    list.sort((a, b) =>
      sort === 'title'
        ? a.title.localeCompare(b.title) || a.artist.localeCompare(b.artist)
        : a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title),
    );
    return list;
  }, [songs, filter, sort]);

  // Close on outside click.
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  // Focus the filter box each time the panel opens.
  useEffect(() => {
    if (open) filterRef.current?.focus();
  }, [open]);

  const openPanel = () => {
    setFilter('');
    setOpen(true);
    onOpen?.();
  };

  const choose = (id: string) => {
    onSelect(id);
    setOpen(false);
  };

  if (songs.length === 0) return null;

  return (
    <div className="song-picker" ref={rootRef}>
      <button
        className="song-select"
        onClick={() => (open ? setOpen(false) : openPanel())}
        title="Choose a song"
      >
        {label}
      </button>
      {open && (
        <div className="song-panel">
          <input
            ref={filterRef}
            className="song-filter"
            type="text"
            placeholder="Filter songs…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setOpen(false);
            }}
          />
          <select
            className="song-sort"
            value={sort}
            onChange={(e) => setSort(e.target.value as 'artist' | 'title')}
            title="Sort the song list"
          >
            <option value="artist">Artist A–Z</option>
            <option value="title">Title A–Z</option>
          </select>
          <div className="song-list">
            {visible.length === 0 && <div className="song-empty">no matches</div>}
            {visible.map((s) => (
              <button
                key={s.id}
                className={`song-item${s.id === value ? ' active' : ''}`}
                onClick={() => choose(s.id)}
              >
                {songLabel(s)}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
