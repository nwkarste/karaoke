interface Props {
  hasSelection: boolean;
  onDelete: () => void;
  onAdd: () => void;
  onSave: () => void;
}

/** Toolbar shown while editing the note bar. */
export function EditBar({ hasSelection, onDelete, onAdd, onSave }: Props) {
  return (
    <div className="editbar">
      <button onClick={onAdd}>＋ Add note</button>
      <button onClick={onDelete} disabled={!hasSelection}>
        🗑 Delete
      </button>
      <button onClick={onSave} className="primary">
        💾 Save reference
      </button>
      <span className="editbar-hint">
        drag a note to move / change pitch · drag an edge to resize · click
        empty space to add · click a note to select
      </span>
    </div>
  );
}
