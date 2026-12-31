"""Real-time karaoke sessions (Jackbox-style).

A session is a small, server-authoritative state channel shared by the host
(the singer's machine, which plays the backing track + mic) and one or more
phone "remotes". Clients send commands; the server applies them to the
session state and broadcasts the new state to every member.

The host reconciles state changes into local playback (load song, play/pause,
seek-to-start). Phones just display the state and send commands.

State model:
    current      the song id being played/loaded (or None)
    playing      whether playback is running
    queue        up-next song ids (FIFO)
    restart_seq  bumped on each restart so the host knows to seek to 0
    volume       backing-track volume (0..1) — the shared session mixer
    octave       transposition in semitones (-24..24); 0 = the artist's key
    offset       track->song time offset in seconds (-2..0); 0 = in sync
"""
from __future__ import annotations

import asyncio
import json
from dataclasses import dataclass, field
from typing import Any


@dataclass
class SessionState:
    current: str | None = None
    playing: bool = False
    queue: list[str] = field(default_factory=list)
    restart_seq: int = 0
    volume: float = 1.0
    octave: int = 0
    offset: float = 0.0

    def to_dict(self) -> dict[str, Any]:
        return {
            "current": self.current,
            "playing": self.playing,
            "queue": list(self.queue),
            "restart_seq": self.restart_seq,
            "volume": self.volume,
            "octave": self.octave,
            "offset": self.offset,
        }


class Session:
    def __init__(self, code: str) -> None:
        self.code = code
        self.state = SessionState()
        self.members: set[Any] = set()  # connected websockets

    def apply(
        self,
        cmd: str,
        song_id: str | None = None,
        queue: list[str] | None = None,
        value: Any = None,
    ) -> bool:
        """Apply a command to the state. Returns True if anything changed."""
        s = self.state
        if cmd == "queue" and song_id:
            # The first queued song becomes the current one (so the host can
            # hit Play); later ones line up behind it.
            if s.current is None:
                s.current = song_id
            else:
                s.queue.append(song_id)
            return True
        if cmd == "reorder_queue" and queue is not None:
            # Only accept a valid reordering of the current queue (same
            # items, same counts) so a client can't inject arbitrary songs.
            if sorted(queue) == sorted(s.queue) and list(queue) != list(s.queue):
                s.queue = list(queue)
                return True
            return False
        if cmd == "remove_from_queue" and song_id:
            # Remove the first occurrence of the song from the queue.
            if song_id in s.queue:
                s.queue.remove(song_id)
                return True
            return False
        if cmd == "skip":
            if s.queue:
                s.current = s.queue.pop(0)
                return True
            return False
        if cmd == "play":
            if not s.playing:
                s.playing = True
                return True
            return False
        if cmd == "pause":
            if s.playing:
                s.playing = False
                return True
            return False
        if cmd == "restart":
            s.restart_seq += 1
            return True
        if cmd in ("set_volume", "set_octave", "set_offset"):
            # Mixer commands from remotes. The value must be a plain number
            # (bools are rejected — True would otherwise sneak in as 1);
            # out-of-range values are clamped into the slider ranges rather
            # than rejected, so a hostile client can't poison the state.
            if isinstance(value, bool) or not isinstance(value, (int, float)):
                return False
            if cmd == "set_volume":
                new = min(1.0, max(0.0, float(value)))
                if new != s.volume:
                    s.volume = new
                    return True
                return False
            if cmd == "set_offset":
                # The offset only compensates mic-vs-track lag, so it lives
                # in -2..0s. Quantize to 0.1s increments, like the host's
                # offset field (step=0.1), so slider float noise never
                # reaches the state.
                new_offset = round(min(0.0, max(-2.0, float(value))), 1)
                if new_offset != s.offset:
                    s.offset = new_offset
                    return True
                return False
            new_octave = min(24, max(-24, int(value)))
            if new_octave != s.octave:
                s.octave = new_octave
                return True
            return False
        if cmd == "clear_queue":
            if s.queue:
                s.queue.clear()
                return True
            return False
        if cmd == "set" and song_id:
            if s.current != song_id:
                s.current = song_id
                return True
            return False
        return False

    async def broadcast(self) -> None:
        """Send the current state to every member, dropping dead sockets."""
        msg = json.dumps({"type": "state", "state": self.state.to_dict()})
        members = list(self.members)
        # Send concurrently: sequential awaits serialize latency across
        # members (each send blocks on a remote phone's socket).
        results = await asyncio.gather(
            *(ws.send_text(msg) for ws in members), return_exceptions=True
        )
        for ws, result in zip(members, results, strict=True):
            if isinstance(result, Exception):
                self.members.discard(ws)


class SessionManager:
    """Holds all active sessions, keyed by upper-cased code."""

    def __init__(self) -> None:
        self._sessions: dict[str, Session] = {}

    def get(self, code: str) -> Session:
        key = code.strip().upper()
        sess = self._sessions.get(key)
        if sess is None:
            sess = Session(key)
            self._sessions[key] = sess
        return sess

    def drop_if_empty(self, code: str) -> None:
        key = code.strip().upper()
        sess = self._sessions.get(key)
        if sess is not None and not sess.members:
            del self._sessions[key]


def parse_command(
    text: str,
) -> tuple[str, str | None, list[str] | None, Any]:
    """Parse an inbound client message into ``(cmd, songId, queue, value)``.

    Malformed input yields ``("", None, None, None)`` so callers can ignore
    it. ``value`` is the raw payload of the mixer commands (``set_volume``,
    ``set_octave``, ``set_offset``); validation and clamping happen in
    :meth:`Session.apply`.
    """
    try:
        d = json.loads(text)
    except (json.JSONDecodeError, TypeError):
        return ("", None, None, None)
    if not isinstance(d, dict):
        return ("", None, None, None)
    cmd = str(d.get("cmd", "") or "")
    song_id = d.get("songId")
    queue_raw = d.get("queue")
    queue = [str(x) for x in queue_raw] if isinstance(queue_raw, list) else None
    return (
        cmd,
        str(song_id) if song_id else None,
        queue,
        d.get("value"),
    )
