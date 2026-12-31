// Node-runnable tests for the session client: URL building, command framing,
// and state delivery. `npm test` in web/.
import { Session, sessionWsUrl, type SessionState } from './session';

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

// --- Command framing + state delivery (fake WebSocket) ----------------------

/** A minimal fake WebSocket: records sent frames, never connects for real. */
class FakeWebSocket {
  static OPEN = 1;
  static instances: FakeWebSocket[] = [];
  readonly url: string;
  readyState = 1; // OPEN
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.readyState = 3;
  }
}

const OrigWebSocket = globalThis.WebSocket;
globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
try {
  const received: SessionState[] = [];
  const session = new Session('ABCD', { onState: (st) => received.push(st) });
  session.connect('http://host:8000');
  const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
  if (!ws) throw new Error('FakeWebSocket: no instance created');

  // Commands carry their payload fields as given (absent ones are omitted;
  // key order matches the literal so the frames compare as strings).
  session.send('set_volume', undefined, undefined, 0.5);
  session.send('set_octave', undefined, undefined, -12);
  session.send('set_offset', undefined, undefined, -1.5);
  session.send('queue', 'song-1');
  eq(ws.sent.length, 4, 'four frames sent');
  eq(
    ws.sent[0],
    JSON.stringify({ cmd: 'set_volume', value: 0.5 }),
    'set_volume carries value',
  );
  eq(
    ws.sent[1],
    JSON.stringify({ cmd: 'set_octave', value: -12 }),
    'set_octave carries value',
  );
  eq(
    ws.sent[2],
    JSON.stringify({ cmd: 'set_offset', value: -1.5 }),
    'set_offset carries value',
  );
  eq(
    ws.sent[3],
    JSON.stringify({ cmd: 'queue', songId: 'song-1' }),
    'queue carries songId',
  );

  // A state frame (with the new mixer fields) reaches onState.
  ws.onmessage?.({
    data: JSON.stringify({
      type: 'state',
      state: {
        current: null,
        playing: false,
        queue: [],
        restart_seq: 0,
        volume: 0.4,
        octave: 12,
        offset: -1.5,
      },
    }),
  });
  eq(received.length, 1, 'state frame delivered to onState');
  eq(received[0].volume, 0.4, 'state carries volume');
  eq(received[0].octave, 12, 'state carries octave');
  eq(received[0].offset, -1.5, 'state carries offset');
  session.close();
} finally {
  globalThis.WebSocket = OrigWebSocket;
}

console.log('all session tests passed');
