// Node-runnable tests for the reference-server API client: `npm test` in web/.
import type { Reference } from './reference';
import {
  ApiError,
  createSong,
  deleteSong,
  getSong,
  listSongs,
  saveSong,
  trackUrl,
  uploadTrack,
} from './api';

const ref: Reference = {
  version: 1,
  source: 't.mp3',
  sampleRate: 44100,
  frames: { hop: 0.01, f0: [440], voice: [1] },
  notes: [],
  duration: 1,
};

const song = {
  id: 'a-b',
  title: 'A',
  artist: 'B',
  duration: 1,
  created_at: '',
  updated_at: '',
};

let failures = 0;
function check(cond: boolean, msg: string): void {
  if (cond) {
    console.log(`ok   ${msg}`);
  } else {
    failures++;
    console.error(`FAIL ${msg}`);
  }
}

/** Swap in a fake fetch; returns a restore function. */
function mockFetch(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
): () => void {
  const orig = globalThis.fetch;
  globalThis.fetch = ((url: string, init?: RequestInit) =>
    handler(url, init)) as unknown as typeof fetch;
  return () => {
    globalThis.fetch = orig;
  };
}

function ok(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function main(): Promise<void> {
  {
    let seen = '';
    const restore = mockFetch((url) => {
      seen = url;
      return ok([song]);
    });
    try {
      const songs = await listSongs('http://x:8000/');
      check(
        seen === 'http://x:8000/api/references',
        'listSongs GETs /api/references (trailing slash stripped)',
      );
      check(songs[0].id === 'a-b', 'listSongs returns the songs');
    } finally {
      restore();
    }
  }
  {
    let seen = '';
    const restore = mockFetch((url) => {
      seen = url;
      return ok({ ...song, reference: ref });
    });
    try {
      const got = await getSong('http://x', 'a b');
      check(
        seen === 'http://x/api/references/a%20b',
        'getSong URL-encodes the id',
      );
      check(got.reference.duration === 1, 'getSong returns the reference');
    } finally {
      restore();
    }
  }
  {
    let body = '';
    let method = '';
    const restore = mockFetch((_url, init) => {
      body = (init?.body as string) ?? '';
      method = init?.method ?? '';
      return ok({ ...song, reference: ref });
    });
    try {
      await saveSong('http://x', 'a-b', {
        title: 'A',
        artist: 'B',
        reference: ref,
      });
      check(method === 'PUT', 'saveSong uses PUT');
      check(
        body.includes('"title":"A"') && body.includes('"artist":"B"'),
        'saveSong sends the JSON payload',
      );
    } finally {
      restore();
    }
  }
  {
    let path = '';
    let method = '';
    const restore = mockFetch((url, init) => {
      path = url;
      method = init?.method ?? '';
      return ok({ ...song, reference: ref });
    });
    try {
      await createSong('http://x', { title: 'A', artist: 'B', reference: ref });
      check(path === 'http://x/api/references', 'createSong posts to /api/references');
      check(method === 'POST', 'createSong uses POST');
    } finally {
      restore();
    }
  }
  {
    let path = '';
    let method = '';
    const restore = mockFetch((url, init) => {
      path = url;
      method = init?.method ?? '';
      return new Response(null, { status: 204 });
    });
    try {
      await deleteSong('http://x', 'a b');
      check(
        path === 'http://x/api/references/a%20b',
        'deleteSong deletes /api/references/{id} (URL-encoded)',
      );
      check(method === 'DELETE', 'deleteSong uses DELETE');
    } finally {
      restore();
    }
  }
  {
    const restore = mockFetch(() =>
      new Response(JSON.stringify({ detail: 'reference not found' }), {
        status: 404,
      }),
    );
    try {
      let err: unknown = null;
      try {
        await getSong('http://x', 'nope');
      } catch (e) {
        err = e;
      }
      check(
        err instanceof ApiError && err.message === 'reference not found',
        'non-2xx raises ApiError with the server detail',
      );
    } finally {
      restore();
    }
  }
  {
    const restore = mockFetch(() => {
      throw new TypeError('network down');
    });
    try {
      let err: unknown = null;
      try {
        await listSongs('http://x');
      } catch (e) {
        err = e;
      }
      check(
        err instanceof ApiError && /Cannot reach/.test(err.message),
        'network failure raises a friendly ApiError',
      );
    } finally {
      restore();
    }
  }

  {
    // trackUrl is a pure function — no fetch needed.
    check(
      trackUrl('http://x:8000/', 'a b') ===
        'http://x:8000/api/references/a%20b/track',
      'trackUrl builds the /track URL (trailing slash stripped, id encoded)',
    );
  }
  {
    let path = '';
    let method = '';
    let body = '';
    const restore = mockFetch((url, init) => {
      path = url;
      method = init?.method ?? '';
      body = (init?.body as string) ?? '';
      return ok({ ...song, has_track: true, track_format: 'wav' });
    });
    try {
      const s = await uploadTrack('http://x', 'a-b', 'aGk=', 'wav');
      check(
        path === 'http://x/api/references/a-b/track',
        'uploadTrack PUTs /api/references/{id}/track',
      );
      check(method === 'PUT', 'uploadTrack uses PUT');
      check(
        body.includes('"track":"aGk="') && body.includes('"track_format":"wav"'),
        'uploadTrack sends base64 + format',
      );
      check(s.has_track === true, 'uploadTrack returns the song with has_track');
    } finally {
      restore();
    }
  }

  if (failures > 0) {
    // Throwing makes the runner (tsx) exit non-zero without needing Node types.
    throw new Error(`${failures} api test(s) failed`);
  }
  console.log('\nall api tests passed');
}

main().catch((err) => {
  // Rethrow so the runner (tsx) exits non-zero on a real error.
  throw err;
});
