import type { Reference } from './reference';

/** A song as listed by the reference server (no reference payload). */
export interface Song {
  id: string;
  title: string;
  artist: string;
  duration: number;
  created_at: string;
  updated_at: string;
}

/** A song including its reference payload. */
export interface SongWithRef extends Song {
  reference: Reference;
}

/** The payload for creating/updating a song on the server. */
export interface SongPayload {
  title: string;
  artist: string;
  reference: Reference;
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
