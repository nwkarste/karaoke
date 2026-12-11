// YouTube -> reference extraction jobs (queued, processed one at a time on
// the server). Same flow as the phone remote.
import { useCallback, useEffect, useState } from 'react';
import {
  getExtractJob,
  submitExtractJob,
  type ExtractJob,
} from '../api';

/**
 * Owns the YouTube-add state: the URL input, the job list, submission, and
 * the 3 s polling of active jobs (finished jobs are removed after 8/15 s so
 * the user can see the result). `onJobDone` refreshes the song list when a
 * job finishes; `onError` surfaces submission failures.
 */
export function useYouTubeJobs(
  serverUrl: string,
  onJobDone: () => void,
  onError: (msg: string) => void,
) {
  const [ytUrl, setYtUrl] = useState('');
  const [ytJobs, setYtJobs] = useState<ExtractJob[]>([]);

  // Submit a YouTube URL for extraction (queued, processed one at a time on
  // the server).
  const submitYt = useCallback(async () => {
    const url = ytUrl.trim();
    if (!url || !serverUrl) return;
    const placeholder: ExtractJob = {
      id: '',
      url,
      status: 'queued',
      title: null,
      artist: null,
      song_id: null,
      error: null,
      created_at: '',
    };
    setYtJobs((prev) => [...prev, placeholder]);
    setYtUrl('');
    try {
      const job = await submitExtractJob(serverUrl, url);
      // Replace the placeholder with the real job (has an id).
      setYtJobs((prev) => prev.map((j) => (j === placeholder ? job : j)));
    } catch (e) {
      setYtJobs((prev) => prev.filter((j) => j !== placeholder));
      onError(e instanceof Error ? e.message : String(e));
    }
  }, [ytUrl, serverUrl, onError]);

  // Poll all active extraction jobs; refresh the song list when one
  // finishes. Remove finished jobs from the list after 8 s (so the user
  // can see the result).
  useEffect(() => {
    const active = ytJobs.filter(
      (j) => j.status === 'queued' || j.status === 'processing',
    );
    if (active.length === 0 || !serverUrl) return;
    const t = setInterval(() => {
      for (const job of active) {
        getExtractJob(serverUrl, job.id)
          .then((j) => {
            setYtJobs((prev) => prev.map((x) => (x.id === j.id ? j : x)));
            if (j.status === 'done') {
              onJobDone();
              // Remove the finished job after 8 s.
              setTimeout(() => {
                setYtJobs((prev) => prev.filter((x) => x.id !== j.id));
              }, 8000);
            }
            if (j.status === 'error') {
              setTimeout(() => {
                setYtJobs((prev) => prev.filter((x) => x.id !== j.id));
              }, 15000);
            }
          })
          .catch(() => {});
      }
    }, 3000);
    return () => clearInterval(t);
  }, [ytJobs, serverUrl, onJobDone]);

  return { ytUrl, setYtUrl, ytJobs, submitYt };
}
