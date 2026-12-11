// The YouTube-add form: URL input + Add button + per-job status. Pure props,
// memoized so the per-frame App re-renders (pos/score) don't touch it.
import { memo } from 'react';
import type { ExtractJob } from '../api';

interface Props {
  ytUrl: string;
  ytJobs: ExtractJob[];
  onUrlChange: (url: string) => void;
  onSubmit: () => void;
}

export const YouTubeAdd = memo(function YouTubeAdd({
  ytUrl,
  ytJobs,
  onUrlChange,
  onSubmit,
}: Props) {
  return (
    <div className="yt-add">
      <input
        className="yt-input"
        type="url"
        placeholder="Add a song from YouTube (https://youtube.com/watch?v=…)"
        value={ytUrl}
        onChange={(e) => onUrlChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void onSubmit();
        }}
      />
      <button className="yt-add-btn" onClick={() => void onSubmit()} disabled={!ytUrl.trim()}>
        ➕ Add song
      </button>
      {ytJobs.length > 0 && (
        <div className="yt-jobs">
          {ytJobs.map((j) => (
            <span key={j.id || j.url} className={`yt-status yt-${j.status}`}>
              {j.status === 'queued' && '⏳ Queued…'}
              {j.status === 'processing' &&
                `⏳ ${j.title ?? 'Downloading & extracting…'}`}
              {j.status === 'done' && `✅ Added ${j.title ?? ''}`}
              {j.status === 'error' && `❌ ${j.error ?? 'failed'}`}
            </span>
          ))}
        </div>
      )}
    </div>
  );
});
