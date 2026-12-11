import type { Reference } from './reference';

/** A single line of timestamped lyrics. */
export interface LyricLine {
  /** Start time in seconds. */
  start: number;
  /** End time in seconds. */
  end: number;
  /** The lyric text. */
  text: string;
}

/** A song as listed by the reference server (no reference payload). */
export interface Song {
  /** Integer primary key, stringified (stable; not derived from title/artist). */
  id: string;
  /** Human-readable slug alias (e.g. "the-beatles-let-it-be"), for URLs/display. */
  slug: string;
  title: string;
  artist: string;
  duration: number;
  created_at: string;
  updated_at: string;
  /** True if this song has a backing track stored on the server. */
  has_track: boolean;
  /** The backing track's format ("wav", "mp3", ...), or null. */
  track_format: string | null;
  /** True if this song has timestamped lyrics. */
  has_lyrics: boolean;
}

/** A song including its reference payload. */
export interface SongWithRef extends Song {
  reference: Reference;
  /** The song's timestamped lyrics, or null if none. */
  lyrics: LyricLine[] | null;
}

/** The payload for creating/updating a song on the server. */
export interface SongPayload {
  title: string;
  artist: string;
  reference: Reference;
  /** Edited lyrics (timestamped lines); omit to leave the stored ones intact. */
  lyrics?: LyricLine[];
}

/** Error raised for any failed server request. */
export class ApiError extends Error {}

function baseUrl(base: string): string {
  return base.replace(/\/+$/, '');
}

async function request<T>(
  base: string,
  path: string,
  init?: RequestInit,
): Promise<T> {
  const url = `${baseUrl(base)}${path}`;
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new ApiError(`Cannot reach the server at ${base}`);
  }
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    try {
      const body = (await res.json()) as { detail?: unknown };
      if (typeof body.detail === 'string') detail = body.detail;
    } catch {
      /* non-JSON body */
    }
    throw new ApiError(detail);
  }
  if (res.status === 204) return null as T;
  return (await res.json()) as T;
}

export function listSongs(base: string): Promise<Song[]> {
  return request<Song[]>(base, '/api/references');
}

export function getSong(base: string, id: string): Promise<SongWithRef> {
  return request<SongWithRef>(
    base,
    `/api/references/${encodeURIComponent(id)}`,
  );
}

export function saveSong(
  base: string,
  id: string,
  payload: SongPayload,
): Promise<SongWithRef> {
  return request<SongWithRef>(
    base,
    `/api/references/${encodeURIComponent(id)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );
}

export function createSong(
  base: string,
  payload: SongPayload,
): Promise<SongWithRef> {
  return request<SongWithRef>(base, '/api/references', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function deleteSong(base: string, id: string): Promise<null> {
  return request<null>(
    base,
    `/api/references/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
  );
}

/** The URL that serves a song's backing track bytes. */
export function trackUrl(base: string, id: string): string {
  return `${baseUrl(base)}/api/references/${encodeURIComponent(id)}/track`;
}

/** Upload/replace a song's backing track (base64 audio + format). */
export function uploadTrack(
  base: string,
  id: string,
  trackBase64: string,
  trackFormat: string,
): Promise<Song> {
  return request<Song>(
    base,
    `/api/references/${encodeURIComponent(id)}/track`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ track: trackBase64, track_format: trackFormat }),
    },
  );
}

/** A YouTube->reference extraction job and its progress. */
export interface ExtractJob {
  id: string;
  url: string;
  /** queued | processing | done | error */
  status: string;
  title: string | null;
  artist: string | null;
  song_id: string | null;
  error: string | null;
  created_at: string;
}

/** Submit a YouTube URL for extraction (queued, processed one at a time). */
export function submitExtractJob(
  base: string,
  url: string,
): Promise<ExtractJob> {
  return request<ExtractJob>(base, '/api/extract-jobs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  });
}

/** Poll the status of a submitted extraction job. */
export function getExtractJob(base: string, id: string): Promise<ExtractJob> {
  return request<ExtractJob>(
    base,
    `/api/extract-jobs/${encodeURIComponent(id)}`,
  );
}

/** Read a File's bytes as a base64 string (for track upload). */
export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      // The data URL is "data:<mime>;base64,<payload>"; strip the prefix.
      const s = String(reader.result);
      resolve(s.slice(s.indexOf(',') + 1));
    };
    reader.onerror = () => reject(new Error('could not read file'));
    reader.readAsDataURL(file);
  });
}
