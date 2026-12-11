interface Props {
  hasSelection: boolean;
  lockAxis: 'none' | 'time' | 'pitch';
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onDelete: () => void;
  onAdd: () => void;
  onSave: () => void;
  onDone: () => void;
  /** True while there are unsaved changes; shows a badge on Save reference. */
  dirty: boolean;
  title: string;
  artist: string;
  onTitleChange: (v: string) => void;
  onArtistChange: (v: string) => void;
}

/** Toolbar shown while editing the note bar. */
export function EditBar({
  hasSelection,
  lockAxis,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onDelete,
  onAdd,
  onSave,
  onDone,
  dirty,
  title,
  artist,
  onTitleChange,
  onArtistChange,
}: Props) {
  return (
    <div className="editbar">
      <div className="editbar-meta">
        <input
          className="editbar-artist"
          type="text"
          placeholder="Artist"
          value={artist}
          onChange={(e) => onArtistChange(e.target.value)}
        />
        <input
          className="editbar-title"
          type="text"
          placeholder="Song title"
          value={title}
          onChange={(e) => onTitleChange(e.target.value)}
        />
      </div>
      <button onClick={onAdd}>＋ Add note</button>
      <button onClick={onDelete} disabled={!hasSelection}>
        🗑 Delete
      </button>
      <button onClick={onUndo} disabled={!canUndo} title="Undo (Ctrl/Cmd+Z)">
        ↶ Undo
      </button>
      <button
        onClick={onRedo}
        disabled={!canRedo}
        title="Redo (Ctrl/Cmd+Shift+Z)"
      >
        ↷ Redo
      </button>
      <button
        onClick={onSave}
        className={'primary' + (dirty ? ' dirty' : '')}
        title={dirty ? 'You have unsaved changes' : 'Save the reference'}
      >
        💾 Save reference{dirty && <span className="dirty-badge">●</span>}
      </button>
      <button onClick={onDone} className="primary">
        ✓ Done editing
      </button>
      {lockAxis !== 'none' && (
        <span className="editbar-lock">
          🔒 {lockAxis === 'time' ? 'time (X)' : 'pitch (Y)'}
        </span>
      )}
      <span className="editbar-hint">
        drag a note to move / pitch · drag an edge to resize · drag empty
        space to box-select · shift+click to add to selection · X locks time ·
        Y locks pitch · pitch snaps by octave (hold Shift for any note)
      </span>
    </div>
  );
}
