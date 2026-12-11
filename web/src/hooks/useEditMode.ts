// Edit mode: locally edit the note bar + lyrics, then re-export the
// reference. The edit state is CANONICAL (untransposed); the display applies
// the octave slider on top (see the editRef/activeRef computation in App),
// and a display-space drag is converted back to canonical on the way in
// (displayNotesToCanonical) so the slider never bakes into the saved song.
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { saveSong, type Song, type LyricLine } from '../api';
import { displayNotesToCanonical } from '../editMode';
import {
  buildReference,
  midiToHz,
  midiToName,
  type Reference,
  type RefNote,
} from '../reference';

export interface EditDeps {
  /** The canonical (untransposed) loaded reference. */
  ref: Reference | null;
  /** The octave slider (semis) — display-space drags are undone by it. */
  transpose: number;
  /**
   * Song position (for addNote / pasteNotes), as a ref: both are event
   * handlers, and a stable ref avoids re-creating them every frame (and
   * breaks the pos -> usePlayback -> activeRef -> useEditMode cycle).
   */
  posRef: RefObject<number>;
  /** The canonical lyrics (seeded into the editable copy). */
  lyrics: LyricLine[] | null;
  /** The server song this reference came from (null for a local file). */
  serverSong: Song | null;
  serverUrl: string;
  // Save-path setters.
  setRef: (r: Reference) => void;
  setLyrics: (l: LyricLine[] | null) => void;
  setSongs: (updater: (list: Song[]) => Song[]) => void;
  setServerSong: (s: Song) => void;
  setError: (msg: string | null) => void;
}

export function useEditMode({
  ref,
  transpose,
  posRef,
  lyrics,
  serverSong,
  serverUrl,
  setRef,
  setLyrics,
  setSongs,
  setServerSong,
  setError,
}: EditDeps) {
  const [editing, setEditing] = useState(false);
  const [editableNotes, setEditableNotes] = useState<RefNote[] | null>(null);
  // A local copy of the lyrics while editing (null when not editing).
  const [editableLyrics, setEditableLyrics] =
    useState<LyricLine[] | null>(null);
  // Indices of the lyric lines selected for a bulk time-shift.
  const [selectedLyrics, setSelectedLyrics] = useState<number[]>([]);
  const [lyricShift, setLyricShift] = useState(0);
  // Find/replace for the lyric text editor.
  const [lyricFind, setLyricFind] = useState('');
  const [lyricReplace, setLyricReplace] = useState('');
  const [editTitle, setEditTitle] = useState('');
  const [editArtist, setEditArtist] = useState('');
  const [selected, setSelected] = useState<number[]>([]);
  const [lockAxis, setLockAxis] = useState<'none' | 'time' | 'pitch'>('none');
  // Copied notes for paste (their absolute positions); null if nothing copied.
  const [noteClipboard, setNoteClipboard] = useState<RefNote[] | null>(null);
  // The edit state at the start of this editing session; used to detect
  // unsaved changes (isDirty) without wrapping every edit callback. A state
  // (not a ref) so that resetting it after a save re-runs the isDirty memo.
  const [editBaseline, setEditBaseline] = useState<{
    notes: RefNote[];
    lyrics: LyricLine[];
    title: string;
    artist: string;
  } | null>(null);
  const [past, setPast] = useState<RefNote[][]>([]);
  const [future, setFuture] = useState<RefNote[][]>([]);

  const inGestureRef = useRef(false);
  const editableNotesRef = useRef<RefNote[] | null>(null);
  useEffect(() => {
    editableNotesRef.current = editableNotes;
  }, [editableNotes]);

  // The reference shown/scored in edit mode: the loaded reference's original
  // frame track stays untouched (no frame rebuild per drag frame); only the
  // notes are swapped for the local canonical edit copy. The frames are
  // rebuilt once, at save time (see saveReference), so a saved file is
  // self-consistent.
  const editRef = useMemo(
    () => (editableNotes && ref ? { ...ref, notes: editableNotes } : null),
    [editableNotes, ref],
  );

  // True while the current edit session has unsaved changes (notes, lyrics,
  // title, or artist differ from the baseline captured in startEditing).
  const isDirty = useMemo(() => {
    if (!editing || !editBaseline) return false;
    return (
      JSON.stringify(editableNotes ?? []) !==
        JSON.stringify(editBaseline.notes) ||
      JSON.stringify(editableLyrics ?? []) !==
        JSON.stringify(editBaseline.lyrics) ||
      editTitle !== editBaseline.title ||
      editArtist !== editBaseline.artist
    );
  }, [
    editing,
    editBaseline,
    editableNotes,
    editableLyrics,
    editTitle,
    editArtist,
  ]);

  const startEditing = useCallback(() => {
    if (!ref) return;
    // Seed from the CANONICAL reference (untransposed), so the octave slider
    // — a singing/viewing preference — never bakes into the saved song.
    // Editing always operates on the song's real register.
    setEditableNotes(ref.notes.map((n) => ({ ...n })));
    // A local copy of the lyrics to edit (empty if the song has none).
    setEditableLyrics(lyrics ? lyrics.map((l) => ({ ...l })) : []);
    setSelectedLyrics([]);
    setLyricShift(0);
    setEditTitle(serverSong?.title ?? ref.source.replace(/\.\w+$/, ''));
    setEditArtist(serverSong?.artist ?? '');
    setSelected([]);
    setLockAxis('none');
    setPast([]);
    setFuture([]);
    inGestureRef.current = false;
    // Clear any clipboard from a previous edit session (its notes have
    // absolute positions that don't make sense for a different song).
    setNoteClipboard(null);
    // Baseline for unsaved-change detection: the state we just seeded.
    setEditBaseline({
      notes: ref.notes,
      lyrics: lyrics ?? [],
      title: serverSong?.title ?? ref.source.replace(/\.\w+$/, ''),
      artist: serverSong?.artist ?? '',
    });
    setEditing(true);
  }, [ref, serverSong, lyrics]);

  const stopEditing = useCallback(() => {
    setEditing(false);
    setEditBaseline(null);
    setEditableNotes(null);
    setEditableLyrics(null);
    setSelectedLyrics([]);
    setLyricShift(0);
    setSelected([]);
    setLockAxis('none');
    setPast([]);
    setFuture([]);
    inGestureRef.current = false;
  }, []);

  const handleNotesChange = useCallback(
    (notes: RefNote[]) => {
      // The strip operates in DISPLAY space (octave-adjusted); convert back
      // to the canonical register here — otherwise a drag at transpose != 0
      // would store already-transposed notes and the display would apply
      // the shift a second time.
      notes = displayNotesToCanonical(notes, transpose);
      // One history entry per gesture: push the pre-drag state on the first
      // change, then just update for the rest of the drag.
      const prev = editableNotesRef.current;
      if (prev && !inGestureRef.current) {
        inGestureRef.current = true;
        setPast((p) => [...p, prev]);
        setFuture([]);
      }
      setEditableNotes(notes);
    },
    [transpose],
  );

  const handleGestureEnd = useCallback(() => {
    inGestureRef.current = false;
  }, []);

  // Copy the selected notes (their absolute positions) to a local clipboard.
  const copyNotes = useCallback(() => {
    if (!editableNotes || selected.length === 0) return;
    setNoteClipboard(
      selected
        .map((i) => editableNotes[i])
        .filter((n): n is RefNote => Boolean(n))
        .sort((a, b) => a.start - b.start)
        .map((n) => ({ ...n })),
    );
  }, [editableNotes, selected]);

  // Paste the clipboard notes at the playhead: the first copied note's start
  // lands on the current position, the rest keep their relative offsets.
  const pasteNotes = useCallback(() => {
    if (!editableNotes || !noteClipboard || noteClipboard.length === 0) return;
    const firstStart = noteClipboard[0].start;
    const offset = posRef.current - firstStart;
    const pasted = noteClipboard.map((n) => ({
      ...n,
      start: n.start + offset,
      end: n.end + offset,
    }));
    handleNotesChange(
      [...editableNotes, ...pasted].sort((a, b) => a.start - b.start),
    );
    handleGestureEnd();
    setSelected([]);
  }, [editableNotes, noteClipboard, posRef, handleNotesChange, handleGestureEnd]);

  const handleSelectionChange = useCallback((sel: number[]) => {
    setSelected(sel);
  }, []);

  // --- lyrics editing -------------------------------------------------------
  const updateLyricLine = useCallback(
    (i: number, key: 'start' | 'end' | 'text', value: number | string) => {
      setEditableLyrics((prev) =>
        prev ? prev.map((l, j) => (j === i ? { ...l, [key]: value } : l)) : prev,
      );
    },
    [],
  );

  const deleteLyricLine = useCallback((i: number) => {
    setEditableLyrics((prev) => (prev ? prev.filter((_, j) => j !== i) : prev));
  }, []);

  const addLyricLine = useCallback(() => {
    setEditableLyrics((prev) => {
      const base = prev ?? [];
      const last = base[base.length - 1];
      const start = last ? last.end : 0;
      return [...base, { start, end: start + 2, text: '' }];
    });
  }, []);

  const toggleLyricSelect = useCallback((i: number) => {
    setSelectedLyrics((prev) =>
      prev.includes(i) ? prev.filter((j) => j !== i) : [...prev, i],
    );
  }, []);

  // Shift the start/end of every selected lyric line by `delta` seconds
  // (clamped so a line can't start before 0:00).
  const shiftSelectedLyrics = useCallback(
    (delta: number) => {
      setEditableLyrics((prev) => {
        if (!prev) return prev;
        return prev.map((l, i) => {
          if (!selectedLyrics.includes(i)) return l;
          const newStart = Math.max(0, l.start + delta);
          const newEnd = Math.max(newStart, l.end + delta);
          return { ...l, start: newStart, end: newEnd };
        });
      });
    },
    [selectedLyrics],
  );

  // Replace all instances of `find` with `replace` in every lyric line's text.
  const replaceLyricText = useCallback(
    (find: string, replace: string) => {
      if (!find) return;
      setEditableLyrics((prev) =>
        prev
          ? prev.map((l) => ({
              ...l,
              text: l.text.split(find).join(replace),
            }))
          : prev,
      );
    },
    [],
  );

  const addNote = useCallback(() => {
    if (!editableNotes || !ref) return;
    setPast((p) => [...p, editableNotes]);
    setFuture([]);
    const midi = 60; // C4 default
    const start = Math.max(0, Math.min(posRef.current, ref.duration - 0.05));
    const note: RefNote = {
      i: editableNotes.length,
      start,
      end: Math.min(ref.duration, start + 0.5),
      f0: midiToHz(midi),
      midi,
      name: midiToName(midi),
    };
    setEditableNotes([...editableNotes, note]);
    setSelected([editableNotes.length]);
  }, [editableNotes, ref, posRef]);

  const deleteNote = useCallback(() => {
    if (!editableNotes || selected.length === 0) return;
    setPast((p) => [...p, editableNotes]);
    setFuture([]);
    setEditableNotes(editableNotes.filter((_, i) => !selected.includes(i)));
    setSelected([]);
  }, [editableNotes, selected]);

  const undo = useCallback(() => {
    if (past.length === 0) return;
    const prev = past[past.length - 1];
    setPast(past.slice(0, -1));
    setFuture([...future, editableNotesRef.current ?? []]);
    setEditableNotes(prev);
    setSelected([]);
  }, [past, future]);

  const redo = useCallback(() => {
    if (future.length === 0) return;
    const next = future[future.length - 1];
    setFuture(future.slice(0, -1));
    setPast([...past, editableNotesRef.current ?? []]);
    setEditableNotes(next);
    setSelected([]);
  }, [past, future]);

  // Blender-like keys while editing: X locks time, Y locks pitch,
  // Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z / Ctrl/Cmd+Y redo.
  useEffect(() => {
    if (!editing) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return; // don't hijack keys while typing
      }
      const key = e.key.toLowerCase();
      if (key === 'x') {
        setLockAxis((a) => (a === 'time' ? 'none' : 'time'));
      } else if (key === 'y') {
        setLockAxis((a) => (a === 'pitch' ? 'none' : 'pitch'));
      } else if (key === 'delete' || key === 'backspace') {
        e.preventDefault();
        deleteNote();
      } else if ((e.ctrlKey || e.metaKey) && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if ((e.ctrlKey || e.metaKey) && key === 'y') {
        e.preventDefault();
        redo();
      } else if ((e.ctrlKey || e.metaKey) && key === 'c') {
        e.preventDefault();
        copyNotes();
      } else if ((e.ctrlKey || e.metaKey) && key === 'v') {
        e.preventDefault();
        pasteNotes();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editing, undo, redo, deleteNote, copyNotes, pasteNotes]);

  const saveReference = useCallback(() => {
    // Canonical (untransposed) reference + notes: the octave slider is a
    // singing/viewing preference and must not bake into the saved file.
    if (!editableNotes || !ref) return;
    // Reset the unsaved-changes baseline to the current (saved) state so the
    // indicator clears after a successful save. Called from every save path.
    const resetBaseline = () => {
      setEditBaseline({
        notes: editableNotes.map((n) => ({ ...n })),
        lyrics: (editableLyrics ?? []).map((l) => ({ ...l })),
        title: editTitle.trim(),
        artist: editArtist.trim(),
      });
    };
    const out = buildReference(
      ref.source,
      ref.sampleRate,
      ref.duration,
      ref.frames.hop,
      editableNotes,
    );
    // If the reference came from the server, save it back there (with the
    // possibly-edited title/artist and lyrics).
    if (serverSong && serverUrl) {
      saveSong(serverUrl, serverSong.id, {
        title: editTitle.trim() || serverSong.title,
        artist: editArtist.trim(),
        reference: out,
        lyrics: editableLyrics ?? undefined,
      })
        .then((song) => {
          setServerSong(song);
          // Refresh the song list so the edited title/artist show in the
          // picker.
          setSongs((list) => list.map((s) => (s.id === song.id ? song : s)));
          // Update the in-memory reference and lyrics so exiting edit mode
          // shows the saved notes/lyrics, not the stale pre-edit versions.
          setRef(song.reference);
          setLyrics(song.lyrics);
          resetBaseline();
          setError(null);
        })
        .catch((err) => setError(err instanceof Error ? err.message : String(err)));
      return;
    }
    const text = JSON.stringify(out, null, 2);
    const baseName = editTitle.trim() || ref.source.replace(/\.\w+$/, '');
    const suggestedName = `${baseName}.ref.json`;

    // Prefer the File System Access API (a native "Save As" dialog). It's
    // available in Chromium; fall back to a plain download elsewhere.
    type Writable = {
      write(d: BlobPart): Promise<void>;
      close(): Promise<void>;
    };
    type FileHandle = { createWritable(): Promise<Writable> };
    type PickerWindow = Window & {
      showSaveFilePicker?: (opts: {
        suggestedName: string;
        types: Array<{ description: string; accept: Record<string, string[]> }>;
      }) => Promise<FileHandle>;
    };
    // SAFETY: showSaveFilePicker is a Chromium File System Access API not in
    // the DOM lib; we type it minimally and feature-detect before calling.
    const picker = (window as PickerWindow).showSaveFilePicker;
    if (picker) {
      picker
        .call(window, {
          suggestedName,
          types: [
            {
              description: 'Karaoke reference',
              accept: { 'application/json': ['.json'] },
            },
          ],
        })
        .then((handle) => handle.createWritable())
        .then((w) => w.write(text).then(() => w.close()))
        .then(() => {
          setRef(out);
          resetBaseline();
        })
        .catch((err) => {
          if ((err as Error)?.name !== 'AbortError') {
            setError(`Save failed: ${String(err)}`);
          }
        });
      return;
    }

    // Fallback: download to the browser's default location.
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = suggestedName;
    a.click();
    URL.revokeObjectURL(url);
    setRef(out);
    resetBaseline();
  }, [
    editableNotes,
    ref,
    serverSong,
    serverUrl,
    editTitle,
    editArtist,
    editableLyrics,
    setRef,
    setLyrics,
    setSongs,
    setServerSong,
    setError,
  ]);

  return {
    editing,
    setEditing,
    editableNotes,
    editableLyrics,
    selectedLyrics,
    setSelectedLyrics,
    lyricShift,
    setLyricShift,
    lyricFind,
    setLyricFind,
    lyricReplace,
    setLyricReplace,
    editTitle,
    setEditTitle,
    editArtist,
    setEditArtist,
    selected,
    lockAxis,
    setLockAxis,
    noteClipboard,
    isDirty,
    past,
    future,
    editRef,
    startEditing,
    stopEditing,
    handleNotesChange,
    handleGestureEnd,
    copyNotes,
    pasteNotes,
    handleSelectionChange,
    updateLyricLine,
    deleteLyricLine,
    addLyricLine,
    toggleLyricSelect,
    shiftSelectedLyrics,
    replaceLyricText,
    addNote,
    deleteNote,
    undo,
    redo,
    saveReference,
  };
}
