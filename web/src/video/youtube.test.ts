// Node-runnable tests for the YouTube URL parsers: `npm test` in web/.
import { parseYouTubeUrl, videoIdFromUrl } from './youtube';

let failures = 0;
function check(cond: boolean, msg: string): void {
  if (cond) console.log(`ok   ${msg}`);
  else {
    failures++;
    console.error(`FAIL ${msg}`);
  }
}

check(videoIdFromUrl('dQw4w9WgXcQ') === 'dQw4w9WgXcQ', 'bare 11-char ID');
check(
  videoIdFromUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ') === 'dQw4w9WgXcQ',
  'watch?v= URL',
);
check(
  videoIdFromUrl('https://youtu.be/dQw4w9WgXcQ') === 'dQw4w9WgXcQ',
  'youtu.be short URL',
);
check(
  videoIdFromUrl('https://www.youtube.com/embed/dQw4w9WgXcQ') === 'dQw4w9WgXcQ',
  'embed path',
);
check(
  videoIdFromUrl('https://www.youtube.com/v/dQw4w9WgXcQ') === 'dQw4w9WgXcQ',
  '/v/ path',
);
check(
  videoIdFromUrl(
    'https://www.youtube.com/watch?feature=share&v=dQw4w9WgXcQ',
  ) === 'dQw4w9WgXcQ',
  'v param among other params',
);
check(videoIdFromUrl('https://example.com/watch?v=abc') === null, 'non-YouTube host');
check(videoIdFromUrl('') === null, 'empty string');
check(videoIdFromUrl('not a url') === null, 'garbage');
check(videoIdFromUrl('https://youtu.be/short') === null, 'too-short ID');

// parseYouTubeUrl: single videos and playlists.
{
  const v = parseYouTubeUrl('dQw4w9WgXcQ');
  check(
    !!v && v.kind === 'video' && v.id === 'dQw4w9WgXcQ',
    'parse: bare ID -> video',
  );
  const w = parseYouTubeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  check(
    !!w && w.kind === 'video' && w.id === 'dQw4w9WgXcQ',
    'parse: watch URL -> video',
  );
  const pl = parseYouTubeUrl('https://www.youtube.com/playlist?list=PLabc123');
  check(
    !!pl && pl.kind === 'playlist' && pl.id === 'PLabc123',
    'parse: playlist URL -> playlist',
  );
  const wl = parseYouTubeUrl(
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLabc123',
  );
  check(
    !!wl && wl.kind === 'playlist' && wl.id === 'PLabc123',
    'parse: watch+list -> playlist',
  );
  check(parseYouTubeUrl('https://example.com/x') === null, 'parse: non-YouTube -> null');
  check(parseYouTubeUrl('') === null, 'parse: empty -> null');
}

if (failures > 0) throw new Error(`${failures} youtube test(s) failed`);
console.log('\nall youtube tests passed');
