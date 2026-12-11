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
}: Props) {
  return (
    <div className="editbar">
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
      <button onClick={onSave} className="primary">
        💾 Save reference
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
