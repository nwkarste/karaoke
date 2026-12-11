// Node-runnable tests for the YouTube URL parser: `npm test` in web/.
import { videoIdFromUrl } from './youtube';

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

if (failures > 0) throw new Error(`${failures} youtube test(s) failed`);
console.log('\nall youtube tests passed');
