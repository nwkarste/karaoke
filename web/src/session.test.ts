import { sessionWsUrl } from './session';

function eq(a: unknown, b: unknown, msg: string): void {
  if (a !== b)
    throw new Error(`${msg}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);
}

eq(
  sessionWsUrl('http://10.0.0.189:8443', 'ABCD'),
  'ws://10.0.0.189:8443/ws/session/ABCD',
  'http -> ws',
);
eq(
  sessionWsUrl('https://host:8443/', 'K7X2'),
  'wss://host:8443/ws/session/K7X2',
  'https -> wss, trailing slash stripped',
);
eq(
  sessionWsUrl('http://host:8000//', 'a b'),
  'ws://host:8000/ws/session/a%20b',
  'code is URI-encoded',
);
eq(
  sessionWsUrl('  http://host:8000  ', 'AB'),
  'ws://host:8000/ws/session/AB',
  'whitespace trimmed',
);

console.log('all session tests passed');
