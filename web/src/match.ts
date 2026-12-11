import type { Song } from './api';

/**
 * Noise words that appear in video titles but don't identify the song.
 * Stripping them makes the title comparison robust to "Official Music
 * Video", "(Lyrics)", "HD", etc.
 */
const STOP_WORDS = new Set([
  'the',
  'a',
  'an',
  'and',
  'of',
  'to',
  'in',
  'on',
  'official',
  'officially',
  'music',
  'video',
  'audio',
  'lyrics',
  'lyric',
  'karaoke',
  'hd',
  'hq',
  '4k',
  'remastered',
  'remaster',
  'live',
  'single',
  'album',
  'song',
  'songs',
  'track',
  'youtube',
  'vevo',
]);

/** Lowercase a string into significant tokens (noise words removed). */
export function normalize(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\s']/g, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/^'+|'+$/g, ''))
    .filter((w) => w.length > 0 && !STOP_WORDS.has(w));
}

/** Fraction of `a`'s tokens that also appear in `b`. */
function containment(a: string[], b: string[]): number {
  if (a.length === 0) return 0;
  const setB = new Set(b);
  let hit = 0;
  for (const w of a) if (setB.has(w)) hit += 1;
  return hit / a.length;
}

/** Symmetric containment — penalizes large length differences. */
function symContainment(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  return Math.min(containment(a, b), containment(b, a));
}

/**
 * Parse a YouTube video title (plus optional author/channel) into a candidate
 * song title and artist. Handles "Artist - Title", "Title | Artist", and a
 * bare "Title" (where the author is the artist).
 */
export function parseVideoMeta(
  title: string,
  author: string,
): { title: string; artist: string } {
  let artist = author;
  let songTitle = title;
  const m = title.match(/^(.+?)[\s]*[-|:][\s]*(.+)$/);
  if (m && m[1] && m[2]) {
    const left = m[1].trim();
    const right = m[2].trim();
    // Heuristic: the shorter side is usually the artist.
    if (left.length <= right.length) {
      artist = left;
      songTitle = right;
    }
  }
  return { title: songTitle, artist };
}

/**
 * Fuzzy-match a candidate (title/artist) against a list of songs. Returns the
 * best match and its score, or null if nothing clears the threshold. The title
 * is the primary signal (it must clear the threshold on its own); the artist
 * is a secondary tie-breaker.
 */
export function matchSong(
  candidate: { title: string; artist: string },
  songs: Song[],
  threshold = 0.5,
): { song: Song; score: number } | null {
  const cTitle = normalize(candidate.title);
  const cArtist = normalize(candidate.artist);
  let best: { song: Song; score: number } | null = null;
  for (const song of songs) {
    const sTitle = normalize(song.title);
    const sArtist = normalize(song.artist);
    const titleScore = symContainment(cTitle, sTitle);
    const artistScore = symContainment(cArtist, sArtist);
    const score = 0.7 * titleScore + 0.3 * artistScore;
    if (titleScore >= threshold && score > (best?.score ?? 0)) {
      best = { song, score };
    }
  }
  return best;
}
