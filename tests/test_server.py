"""Tests for the FastAPI + SQLite reference server."""
from __future__ import annotations

import base64

import pytest

pytest.importorskip("fastapi")

from fastapi.testclient import TestClient  # noqa: E402

from karaoke.server import connect, create_app, slugify, unique_slug  # noqa: E402


def _sample_ref(duration: float = 10.0) -> dict:
    return {
        "version": 1,
        "source": "test.mp3",
        "sampleRate": 44100,
        "frames": {"hop": 0.01, "f0": [440.0, 0.0], "voice": [0.9, 0.0]},
        "notes": [
            {"i": 0, "start": 0.0, "end": 0.5, "f0": 440.0, "midi": 69, "name": "A4"}
        ],
        "duration": duration,
    }


def _client(tmp_path) -> TestClient:
    return TestClient(create_app(tmp_path / "test.db"))


def test_slugify():
    assert slugify("The Killers", "Mr. Brightside") == "the-killers-mr-brightside"
    assert slugify("", "Hello, World!") == "hello-world"
    assert slugify() == "reference"
    assert slugify("   ", "   ") == "reference"
    assert slugify("A  B", "C  D") == "a-b-c-d"


def test_unique_slug_collision(tmp_path):
    conn = connect(tmp_path / "t.db")
    try:
        assert unique_slug(conn, "A", "B") == "a-b"
        conn.execute(
            'INSERT INTO "references" '
            "(slug, title, artist, duration, created_at, updated_at, data) "
            "VALUES ('a-b', 'B', 'A', 0, 'x', 'x', '{}')"
        )
        conn.commit()
        assert unique_slug(conn, "A", "B") == "a-b-2"
        assert unique_slug(conn, "C", "D") == "c-d"
    finally:
        conn.close()


def test_upsert_song_inserts_then_updates(tmp_path):
    from karaoke.server import upsert_song

    conn = connect(tmp_path / "t.db")
    try:
        row = upsert_song(
            conn,
            title="Song",
            artist="Artist",
            reference=_sample_ref(),
            track=b"RIFF-fake-wav",
            track_format="wav",
        )
        assert row["slug"] == "artist-song"
        assert row["id"].isdigit()  # integer primary key, stringified
        assert row["has_track"] is True
        # Same title+artist updates the same id (no duplicate row).
        row2 = upsert_song(
            conn,
            title="Song",
            artist="Artist",
            reference=_sample_ref(duration=0.05),
            track=b"RIFF-new-wav",
            track_format="wav",
        )
        assert row2["slug"] == "artist-song"
        assert row2["id"] == row["id"]  # same integer id, no duplicate
        assert row2["duration"] == 0.05
        # Updating without a track leaves the existing track in place.
        row3 = upsert_song(
            conn, title="Song", artist="Artist", reference=_sample_ref()
        )
        assert row3["has_track"] is True
    finally:
        conn.close()


def test_crud_roundtrip(tmp_path):
    client = _client(tmp_path)

    # Create.
    r = client.post(
        "/api/references",
        json={
            "title": "Mr. Brightside",
            "artist": "The Killers",
            "reference": _sample_ref(),
        },
    )
    assert r.status_code == 201, r.text
    song = r.json()
    assert song["slug"] == "the-killers-mr-brightside"
    assert song["id"].isdigit()  # integer primary key, stringified
    assert song["title"] == "Mr. Brightside"
    assert song["artist"] == "The Killers"
    assert song["duration"] == 10.0
    assert song["reference"]["notes"][0]["name"] == "A4"
    assert song["created_at"] == song["updated_at"]
    sid = song["id"]

    # List (no reference blob, sorted by artist/title).
    r = client.get("/api/references")
    assert r.status_code == 200
    songs = r.json()
    assert len(songs) == 1
    assert songs[0]["id"] == sid
    assert "reference" not in songs[0]

    # Get (with reference blob).
    r = client.get(f"/api/references/{sid}")
    assert r.status_code == 200
    got = r.json()
    assert got["reference"]["notes"][0]["f0"] == 440.0
    assert got["reference"]["frames"]["hop"] == 0.01

    # Update (changes duration).
    r = client.put(
        f"/api/references/{sid}",
        json={
            "title": "Mr. Brightside",
            "artist": "The Killers",
            "reference": _sample_ref(duration=12.5),
        },
    )
    assert r.status_code == 200, r.text
    assert r.json()["duration"] == 12.5

    # 404s for unknown ids.
    assert client.get("/api/references/nope").status_code == 404
    assert (
        client.put(
            "/api/references/nope",
            json={"title": "X", "reference": _sample_ref()},
        ).status_code
        == 404
    )
    assert client.delete("/api/references/nope").status_code == 404

    # Delete.
    assert client.delete(f"/api/references/{sid}").status_code == 204
    assert client.get(f"/api/references/{sid}").status_code == 404
    assert client.get("/api/references").json() == []


def test_slug_alias_crud(tmp_path):
    """PUT/DELETE (and track endpoints) must work with the slug alias, not just
    the integer id — GET resolves id-or-slug, and the mutating endpoints used
    to silently no-op for a slug (UPDATE matched 0 rows, DELETE 404'd)."""
    client = _client(tmp_path)
    r = client.post(
        "/api/references",
        json={
            "title": "Mr. Brightside",
            "artist": "The Killers",
            "reference": _sample_ref(),
        },
    )
    assert r.status_code == 201, r.text
    slug = r.json()["slug"]
    assert slug == "the-killers-mr-brightside"

    # Update by slug: the change must actually land.
    r = client.put(
        f"/api/references/{slug}",
        json={
            "title": "Mr. Brightside (Live)",
            "artist": "The Killers",
            "reference": _sample_ref(duration=12.5),
        },
    )
    assert r.status_code == 200, r.text
    assert r.json()["title"] == "Mr. Brightside (Live)"
    assert r.json()["duration"] == 12.5
    # It landed (not a silent no-op with a 200).
    r = client.get(f"/api/references/{slug}")
    assert r.json()["duration"] == 12.5

    # Track endpoints by slug.
    payload = b"slug-track-bytes"
    b64 = base64.b64encode(payload).decode()
    r = client.put(
        f"/api/references/{slug}/track",
        json={"track": b64, "track_format": "wav"},
    )
    assert r.status_code == 200, r.text
    assert r.json()["has_track"] is True
    assert client.get(f"/api/references/{slug}/track").content == payload

    # Delete the track by slug.
    assert client.delete(f"/api/references/{slug}/track").status_code == 204
    assert client.get(f"/api/references/{slug}").json()["has_track"] is False

    # Delete the song by slug: it must go away.
    assert client.delete(f"/api/references/{slug}").status_code == 204
    assert client.get(f"/api/references/{slug}").status_code == 404
    assert client.get("/api/references").json() == []


def test_slug_collision_via_api(tmp_path):
    # POST is idempotent by title+artist (same contract as `karaoke extract
    # --db`): re-POSTing the same title+artist updates in place rather than
    # creating duplicate rows with de-duplicated slugs.
    client = _client(tmp_path)
    for _ in range(3):
        r = client.post(
            "/api/references",
            json={
                "title": "Same Song",
                "artist": "Same Artist",
                "reference": _sample_ref(),
            },
        )
        assert r.status_code == 201, r.text
    songs = client.get("/api/references").json()
    assert [s["slug"] for s in songs] == ["same-artist-same-song"]
    # The row is updated in place: one stable integer id, stringified in the API.
    assert [s["id"] for s in songs] == ["1"]


def test_validation_rejects_empty_title(tmp_path):
    client = _client(tmp_path)
    r = client.post(
        "/api/references",
        json={"title": "", "artist": "X", "reference": _sample_ref()},
    )
    assert r.status_code == 422


def test_track_upload_get_delete(tmp_path):
    client = _client(tmp_path)
    r = client.post(
        "/api/references",
        json={"title": "T", "artist": "A", "reference": _sample_ref()},
    )
    assert r.status_code == 201, r.text
    sid = r.json()["id"]
    assert r.json()["has_track"] is False

    # No track yet -> 404.
    assert client.get(f"/api/references/{sid}/track").status_code == 404

    # Upload a track.
    payload = b"fake-wav-bytes"
    b64 = base64.b64encode(payload).decode()
    r = client.put(
        f"/api/references/{sid}/track",
        json={"track": b64, "track_format": "wav"},
    )
    assert r.status_code == 200, r.text
    assert r.json()["has_track"] is True
    assert r.json()["track_format"] == "wav"

    # Get it back with the right content type.
    r = client.get(f"/api/references/{sid}/track")
    assert r.status_code == 200
    assert r.content == payload
    assert r.headers["content-type"] == "audio/wav"

    # Updating the reference must NOT wipe the track.
    r = client.put(
        f"/api/references/{sid}",
        json={"title": "T", "artist": "A", "reference": _sample_ref(duration=20.0)},
    )
    assert r.status_code == 200
    assert r.json()["has_track"] is True

    # Delete the track.
    assert client.delete(f"/api/references/{sid}/track").status_code == 204
    assert client.get(f"/api/references/{sid}").json()["has_track"] is False
    assert client.get(f"/api/references/{sid}/track").status_code == 404


def test_create_with_track(tmp_path):
    client = _client(tmp_path)
    payload = b"track-bytes"
    b64 = base64.b64encode(payload).decode()
    r = client.post(
        "/api/references",
        json={
            "title": "T2",
            "artist": "A2",
            "reference": _sample_ref(),
            "track": b64,
            "track_format": "mp3",
        },
    )
    assert r.status_code == 201, r.text
    sid = r.json()["id"]
    assert r.json()["has_track"] is True
    assert r.json()["track_format"] == "mp3"
    assert client.get(f"/api/references/{sid}/track").content == payload


def test_track_endpoints_404_for_unknown(tmp_path):
    client = _client(tmp_path)
    assert client.get("/api/references/nope/track").status_code == 404
    assert (
        client.put(
            "/api/references/nope/track",
            json={"track": "aGk=", "track_format": "wav"},
        ).status_code
        == 404
    )
    assert client.delete("/api/references/nope/track").status_code == 404


def test_session_join_and_broadcast(tmp_path):
    client = _client(tmp_path)
    with client.websocket_connect("/ws/session/TEST") as ws1:
        # Joining sends the initial (empty) state.
        assert ws1.receive_json() == {
            "type": "state",
            "state": {
                "current": None,
                "playing": False,
                "queue": [],
                "restart_seq": 0,
                "volume": 1.0,
                "octave": 0,
                "offset": 0.0,
            },
        }
        # Queue a song: with no current song, it becomes current.
        ws1.send_json({"cmd": "queue", "songId": "a"})
        assert ws1.receive_json()["state"]["current"] == "a"
        # Queue a second: it lines up behind the current song.
        ws1.send_json({"cmd": "queue", "songId": "b"})
        assert ws1.receive_json()["state"]["queue"] == ["b"]
        # A second client joins and sees the same state.
        with client.websocket_connect("/ws/session/TEST") as ws2:
            # Joining sends ONE state message reflecting the session so far.
            joined = ws2.receive_json()["state"]
            assert joined["current"] == "a"
            assert joined["queue"] == ["b"]
            # Skip promotes the first queued song to current (both see it).
            ws2.send_json({"cmd": "skip"})
            assert ws1.receive_json()["state"]["current"] == "b"
            assert ws2.receive_json()["state"]["queue"] == []
            # Restart bumps restart_seq for both members.
            ws1.send_json({"cmd": "restart"})
            assert ws1.receive_json()["state"]["restart_seq"] == 1
            assert ws2.receive_json()["state"]["restart_seq"] == 1
            # Play sets playing for both.
            ws2.send_json({"cmd": "play"})
            assert ws1.receive_json()["state"]["playing"] is True
            assert ws2.receive_json()["state"]["playing"] is True


def test_session_isolates_by_code(tmp_path):
    client = _client(tmp_path)
    with client.websocket_connect("/ws/session/AAA") as wa, client.websocket_connect(
        "/ws/session/BBB"
    ) as wb:
        wa.receive_json()  # join state
        wb.receive_json()  # join state
        # AAA queues "x": it becomes AAA's current song.
        wa.send_json({"cmd": "queue", "songId": "x"})
        assert wa.receive_json()["state"]["current"] == "x"
        # BBB queues "y": it becomes BBB's current song — independent of AAA,
        # proving the sessions are isolated. (We don't receive on the other
        # socket — a silent connection would block forever.)
        wb.send_json({"cmd": "queue", "songId": "y"})
        assert wb.receive_json()["state"]["current"] == "y"


def test_session_reorder_queue(tmp_path):
    client = _client(tmp_path)
    with client.websocket_connect("/ws/session/TEST") as ws:
        ws.receive_json()  # join state
        # Queue three songs: "a" becomes current, "b" and "c" line up behind.
        ws.send_json({"cmd": "queue", "songId": "a"})
        ws.receive_json()
        ws.send_json({"cmd": "queue", "songId": "b"})
        ws.receive_json()
        ws.send_json({"cmd": "queue", "songId": "c"})
        state = ws.receive_json()["state"]
        assert state["current"] == "a"
        assert state["queue"] == ["b", "c"]
        # Reorder the queue: "c" before "b".
        ws.send_json({"cmd": "reorder_queue", "queue": ["c", "b"]})
        state = ws.receive_json()["state"]
        assert state["queue"] == ["c", "b"]
        # An invalid reorder (injecting "z") is rejected — no broadcast. A
        # subsequent valid command (restart) triggers one; the queue is
        # unchanged, proving the injection was dropped.
        ws.send_json({"cmd": "reorder_queue", "queue": ["c", "b", "z"]})
        ws.send_json({"cmd": "restart"})
        state = ws.receive_json()["state"]
        assert state["queue"] == ["c", "b"]
        # A no-op reorder (same order) is also rejected — no broadcast.
        ws.send_json({"cmd": "reorder_queue", "queue": ["c", "b"]})
        ws.send_json({"cmd": "restart"})
        state = ws.receive_json()["state"]
        assert state["queue"] == ["c", "b"]


def test_session_remove_from_queue(tmp_path):
    client = _client(tmp_path)
    with client.websocket_connect("/ws/session/TEST") as ws:
        ws.receive_json()  # join state
        # Queue three songs: "a" becomes current, "b" and "c" line up behind.
        ws.send_json({"cmd": "queue", "songId": "a"})
        ws.receive_json()
        ws.send_json({"cmd": "queue", "songId": "b"})
        ws.receive_json()
        ws.send_json({"cmd": "queue", "songId": "c"})
        state = ws.receive_json()["state"]
        assert state["current"] == "a"
        assert state["queue"] == ["b", "c"]
        # Remove "b" from the queue.
        ws.send_json({"cmd": "remove_from_queue", "songId": "b"})
        state = ws.receive_json()["state"]
        assert state["queue"] == ["c"]
        # Removing a song not in the queue is a no-op — no broadcast. A
        # subsequent valid command (restart) triggers one; the queue is
        # unchanged, proving the no-op was dropped.
        ws.send_json({"cmd": "remove_from_queue", "songId": "z"})
        ws.send_json({"cmd": "restart"})
        state = ws.receive_json()["state"]
        assert state["queue"] == ["c"]


def test_session_set_volume_octave_and_offset(tmp_path):
    client = _client(tmp_path)
    with client.websocket_connect("/ws/session/TEST") as ws:
        state = ws.receive_json()["state"]
        # The shared mixer starts at defaults: full volume, artist's key,
        # no time offset.
        assert state["volume"] == 1.0
        assert state["octave"] == 0
        assert state["offset"] == 0.0
        # A remote lowers the backing track, drops the key an octave, and
        # shifts the track by -1.2s (the offset only compensates mic lag,
        # so it lives in -2..0s).
        ws.send_json({"cmd": "set_volume", "value": 0.5})
        state = ws.receive_json()["state"]
        assert state["volume"] == 0.5
        ws.send_json({"cmd": "set_octave", "value": -12})
        state = ws.receive_json()["state"]
        assert state["octave"] == -12
        ws.send_json({"cmd": "set_offset", "value": -1.2})
        state = ws.receive_json()["state"]
        assert state["offset"] == -1.2
        # Off-grid values quantize to 0.1s increments (like the host field).
        ws.send_json({"cmd": "set_offset", "value": -1.26})
        state = ws.receive_json()["state"]
        assert state["offset"] == -1.3
        ws.send_json({"cmd": "set_offset", "value": -1.24})
        state = ws.receive_json()["state"]
        assert state["offset"] == -1.2
        # Out-of-range values are clamped into the slider ranges, not
        # rejected (a hostile client can't poison the mixer).
        ws.send_json({"cmd": "set_volume", "value": 5})
        state = ws.receive_json()["state"]
        assert state["volume"] == 1.0
        ws.send_json({"cmd": "set_octave", "value": 99})
        state = ws.receive_json()["state"]
        assert state["octave"] == 24
        ws.send_json({"cmd": "set_offset", "value": -99})
        state = ws.receive_json()["state"]
        assert state["offset"] == -2.0
        ws.send_json({"cmd": "set_offset", "value": 5})
        state = ws.receive_json()["state"]
        assert state["offset"] == 0.0
        # A non-numeric value is a no-op — no broadcast. A subsequent valid
        # command (restart) triggers one; the mixer is unchanged, proving
        # the bad value was dropped.
        ws.send_json({"cmd": "set_volume", "value": "loud"})
        ws.send_json({"cmd": "restart"})
        state = ws.receive_json()["state"]
        assert state["volume"] == 1.0
        assert state["octave"] == 24
        assert state["offset"] == 0.0
        # Setting the same value again is also a no-op.
        ws.send_json({"cmd": "set_volume", "value": 1.0})
        ws.send_json({"cmd": "restart"})
        state = ws.receive_json()["state"]
        assert state["volume"] == 1.0


# --- payload size limits (unauthenticated API: no memory exhaustion) ---


def test_body_size_limit_413(tmp_path, monkeypatch):
    import karaoke.server as server

    monkeypatch.setattr(server, "MAX_BODY_BYTES", 10)
    client = _client(tmp_path)
    r = client.post(
        "/api/references",
        json={"title": "Song", "reference": _sample_ref()},
    )
    assert r.status_code == 413


def test_track_size_limit(tmp_path, monkeypatch):
    import karaoke.server as server

    monkeypatch.setattr(server, "MAX_TRACK_BYTES", 16)
    client = _client(tmp_path)
    # ~100 decoded bytes: over the 16-byte cap.
    big_track = base64.b64encode(b"x" * 100).decode()
    # Create with an oversized track.
    r = client.post(
        "/api/references",
        json={
            "title": "Song",
            "reference": _sample_ref(),
            "track": big_track,
            "track_format": "wav",
        },
    )
    assert r.status_code == 422
    # Dedicated track endpoint too.
    r = client.post(
        "/api/references",
        json={"title": "Song", "reference": _sample_ref()},
    )
    song_id = r.json()["id"]
    r = client.put(
        f"/api/references/{song_id}/track",
        json={"track": big_track, "track_format": "wav"},
    )
    assert r.status_code == 422
    # A small track still works.
    small_track = base64.b64encode(b"x" * 8).decode()
    r = client.put(
        f"/api/references/{song_id}/track",
        json={"track": small_track, "track_format": "wav"},
    )
    assert r.status_code == 200


def test_reference_size_limit(tmp_path, monkeypatch):
    import karaoke.server as server

    monkeypatch.setattr(server, "MAX_REFERENCE_JSON_BYTES", 100)
    client = _client(tmp_path)
    r = client.post(
        "/api/references", json={"title": "Song", "reference": _sample_ref()}
    )
    assert r.status_code == 422


def test_lyrics_size_limit(tmp_path, monkeypatch):
    import karaoke.server as server

    monkeypatch.setattr(server, "MAX_LYRICS_JSON_BYTES", 100)
    client = _client(tmp_path)
    r = client.post(
        "/api/references",
        json={
            "title": "Song",
            "reference": _sample_ref(),
            "lyrics": [
                {"start": 0.0, "end": 1.0, "text": "hello " * 20},
                {"start": 1.0, "end": 2.0, "text": "world " * 20},
            ],
        },
    )
    assert r.status_code == 422


def test_resolve_row_projections_exclude_track_blob(tmp_path):
    from karaoke.server import _resolve_row, upsert_song

    conn = connect(tmp_path / "t.db")
    try:
        row = upsert_song(
            conn,
            title="Song",
            artist="Artist",
            reference=_sample_ref(),
            track=b"track-bytes",
            track_format="mp3",
        )
        by_id = _resolve_row(conn, row["id"], "id")
        assert by_id is not None
        assert list(by_id.keys()) == ["id", "slug"]
        by_song = _resolve_row(conn, row["id"], "song")
        assert by_song is not None
        assert "track" not in dict(by_song)
        assert by_song["has_track"] == 1
        assert by_song["data"]
    finally:
        conn.close()


def test_track_etag_and_range(tmp_path):
    client = _client(tmp_path)
    payload = {
        "title": "Song",
        "artist": "Artist",
        "reference": _sample_ref(),
        "track": base64.b64encode(b"0123456789").decode(),
        "track_format": "mp3",
    }
    created = client.post("/api/references", json=payload)
    ref_id = created.json()["id"]

    full = client.get(f"/api/references/{ref_id}/track")
    assert full.status_code == 200
    assert full.content == b"0123456789"
    etag = full.headers["etag"]
    assert full.headers["cache-control"]
    assert full.headers["accept-ranges"] == "bytes"

    cached = client.get(
        f"/api/references/{ref_id}/track", headers={"If-None-Match": etag}
    )
    assert cached.status_code == 304
    assert cached.content == b""

    ranged = client.get(
        f"/api/references/{ref_id}/track", headers={"Range": "bytes=2-4"}
    )
    assert ranged.status_code == 206
    assert ranged.content == b"234"
    assert ranged.headers["content-range"] == "bytes 2-4/10"

    suffix = client.get(
        f"/api/references/{ref_id}/track", headers={"Range": "bytes=-3"}
    )
    assert suffix.status_code == 206
    assert suffix.content == b"789"

    bad = client.get(
        f"/api/references/{ref_id}/track", headers={"Range": "bytes=99-100"}
    )
    assert bad.status_code == 416


def test_extractor_reuses_shared_connection(tmp_path):
    import threading

    from karaoke.yt_extract import YouTubeExtractor

    conn = connect(tmp_path / "t.db")
    try:
        lock = threading.Lock()
        extractor = YouTubeExtractor(tmp_path / "t.db", conn=conn, lock=lock)
        assert extractor._conn is conn
        assert extractor._lock is lock
    finally:
        conn.close()
