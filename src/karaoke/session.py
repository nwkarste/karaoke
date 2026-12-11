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
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any


@dataclass
class SessionState:
    current: str | None = None
    playing: bool = False
    queue: list[str] = field(default_factory=list)
    restart_seq: int = 0

    def to_dict(self) -> dict[str, Any]:
        return {
            "current": self.current,
            "playing": self.playing,
            "queue": list(self.queue),
            "restart_seq": self.restart_seq,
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
        dead: list[Any] = []
        for ws in list(self.members):
            try:
                await ws.send_text(msg)
            except Exception:
                dead.append(ws)
        for ws in dead:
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
) -> tuple[str, str | None, list[str] | None]:
    """Parse an inbound client message into ``(cmd, songId, queue)``.

    Malformed input yields ``("", None, None)`` so callers can ignore it.
    """
    try:
        d = json.loads(text)
    except (json.JSONDecodeError, TypeError):
        return ("", None, None)
    if not isinstance(d, dict):
        return ("", None, None)
    cmd = str(d.get("cmd", "") or "")
    song_id = d.get("songId")
    queue_raw = d.get("queue")
    queue = [str(x) for x in queue_raw] if isinstance(queue_raw, list) else None
    return (cmd, str(song_id) if song_id else None, queue)
