// Node-runnable tests for the fuzzy song matcher: `npm test` in web/.
import type { Song } from './api';
import { matchSong, normalize, parseVideoMeta } from './match';

let failures = 0;
function check(cond: boolean, msg: string): void {
  if (cond) {
    console.log(`ok   ${msg}`);
  } else {
    failures++;
    console.error(`FAIL ${msg}`);
  }
}

const songs: Song[] = [
  {
    id: '1',
    slug: 'the-killers-mr-brightside',
    title: 'Mr. Brightside',
    artist: 'The Killers',
    duration: 224,
    created_at: '',
    updated_at: '',
    has_track: false,
    track_format: null,
    has_lyrics: false,
  },
  {
    id: '2',
    slug: 'the-beatles-let-it-be',
    title: 'Let It Be',
    artist: 'The Beatles',
    duration: 243,
    created_at: '',
    updated_at: '',
    has_track: false,
    track_format: null,
    has_lyrics: false,
  },
];

// normalize: strips noise words and punctuation.
check(
  normalize('The Killers - Mr. Brightside (Official Music Video)').join(' ') ===
    'killers mr brightside',
  'normalize strips noise words and punctuation',
);

// parseVideoMeta: "Artist - Title" form.
{
  const p = parseVideoMeta('The Killers - Mr. Brightside (Official Music Video)', '');
  check(p.artist === 'The Killers', 'parseVideoMeta extracts artist from "Artist - Title"');
  check(p.title.includes('Brightside'), 'parseVideoMeta keeps the title');
}
// parseVideoMeta: bare title + author.
{
  const p = parseVideoMeta('Mr. Brightside', 'The Killers');
  check(p.artist === 'The Killers', 'parseVideoMeta uses the author when no "Artist - Title"');
  check(p.title === 'Mr. Brightside', 'parseVideoMeta keeps a bare title');
}

// matchSong: clear matches.
{
  const m = matchSong(
    { title: 'Mr. Brightside (Official Music Video)', artist: 'The Killers' },
    songs,
  );
  check(m?.song.slug === 'the-killers-mr-brightside', 'matchSong finds Mr. Brightside');
}
{
  const m = matchSong({ title: 'let it be', artist: 'beatles' }, songs);
  check(
    m?.song.slug === 'the-beatles-let-it-be',
    'matchSong finds Let It Be (case-insensitive)',
  );
}
// matchSong: no match for an unknown song.
{
  const m = matchSong({ title: 'Bohemian Rhapsody', artist: 'Queen' }, songs);
  check(m === null, 'matchSong returns null for an unknown song');
}
// matchSong: artist alone is not enough — the title must match.
{
  const m = matchSong({ title: 'Completely Random Title', artist: 'The Killers' }, songs);
  check(m === null, 'matchSong does not match on artist alone');
}
// matchSong: empty list / empty candidate never match.
{
  check(matchSong({ title: 'Mr. Brightside', artist: '' }, []) === null, 'matchSong returns null for an empty list');
  check(
    matchSong({ title: '', artist: '' }, songs) === null,
    'matchSong returns null for an empty candidate title',
  );
}

if (failures > 0) {
  // Throwing makes the runner (tsx) exit non-zero without needing Node types.
  throw new Error(`${failures} match test(s) failed`);
}
console.log('\nall match tests passed');
