"""FastAPI server exposing stored karaoke references over SQLite.

The client-side web app loads and saves references through this API so the
same song library is reachable from any machine that can reach the server.

The reference payload is stored verbatim in the ``data`` column (the same
JSON the extractor writes and the web app parses). ``title``/``artist``/
``duration`` are mirrored as columns for listing and search; the slug ``id``
is derived from artist+title for clean, stable URLs.
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import sqlite3
import threading
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import (
    Depends,
    FastAPI,
    HTTPException,
    Request,
    Response,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, field_validator
from starlette.responses import JSONResponse

from .session import SessionManager, parse_command
from .util import now_iso
from .yt_extract import YouTubeExtractor

# The table is created before _migrate runs (so a fresh DB has the new
# integer-id schema), and the indexes after (so an old DB has the slug column
# by the time the slug index is created).
CREATE_TABLE = """
CREATE TABLE IF NOT EXISTS "references" (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  slug          TEXT    NOT NULL UNIQUE,
  title         TEXT    NOT NULL,
  artist        TEXT    NOT NULL DEFAULT '',
  duration      REAL    NOT NULL,
  created_at    TEXT    NOT NULL,
  updated_at    TEXT    NOT NULL,
  data          TEXT    NOT NULL,
  track         BLOB,
  track_format  TEXT,
  lyrics        TEXT
);
"""

CREATE_INDEXES = """
CREATE INDEX IF NOT EXISTS idx_references_artist ON "references" (artist);
CREATE INDEX IF NOT EXISTS idx_references_title  ON "references" (title);
CREATE INDEX IF NOT EXISTS idx_references_artist_title ON "references" (artist, title);
CREATE INDEX IF NOT EXISTS idx_references_slug   ON "references" (slug);
"""

# Columns added after the initial schema; applied to pre-existing DBs.
_MIGRATIONS = [
    ('ALTER TABLE "references" ADD COLUMN track BLOB', "track"),
    ('ALTER TABLE "references" ADD COLUMN track_format TEXT', "track_format"),
    ('ALTER TABLE "references" ADD COLUMN lyrics TEXT', "lyrics"),
]


def connect(db_path: str | Path) -> sqlite3.Connection:
    """Open a connection (WAL mode) and ensure the schema exists.

    ``check_same_thread=False`` so a single app-wide connection can be used
    from FastAPI's thread pool — the caller must serialize access (see the
    lock in ``create_app``).
    """
    conn = sqlite3.connect(str(db_path), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.executescript(CREATE_TABLE)  # no-op if the table already exists
    _migrate(conn)  # old -> new (recreates the table to add the slug column)
    conn.executescript(CREATE_INDEXES)  # no-op if the indexes already exist
    return conn


def _migrate(conn: sqlite3.Connection) -> None:
    """Apply schema migrations (idempotent)."""
    info = {row[1]: row[2] for row in conn.execute('PRAGMA table_info("references")')}
    # Migrate from the old TEXT-slug primary key to an integer id + slug column.
    if info.get("id") == "TEXT":
        _migrate_to_int_id(conn)
        info = {row[1]: row[2] for row in conn.execute('PRAGMA table_info("references")')}
    cols = set(info)
    for stmt, col in _MIGRATIONS:
        if col not in cols:
            conn.execute(stmt)
            cols.add(col)
    conn.commit()


def _migrate_to_int_id(conn: sqlite3.Connection) -> None:
    """Recreate the table with an integer autoincrement id.

    The old TEXT slug primary key becomes the ``slug`` column (kept for
    human-readable URLs); a new integer id is assigned to every row. Title and
    artist are now editable, so the key must not be derived from them.
    """
    conn.executescript(
        "BEGIN;"
        'CREATE TABLE "references_new" ('
        "  id            INTEGER PRIMARY KEY AUTOINCREMENT,"
        "  slug          TEXT    NOT NULL UNIQUE,"
        "  title         TEXT    NOT NULL,"
        "  artist        TEXT    NOT NULL DEFAULT '',"
        "  duration      REAL    NOT NULL,"
        "  created_at    TEXT    NOT NULL,"
        "  updated_at    TEXT    NOT NULL,"
        "  data          TEXT    NOT NULL,"
        "  track         BLOB,"
        "  track_format  TEXT,"
        "  lyrics        TEXT"
        ");"
        'INSERT INTO "references_new" '
        "(slug, title, artist, duration, created_at, updated_at, data, track, "
        "track_format, lyrics) "
        "SELECT id, title, artist, duration, created_at, updated_at, data, track, "
        "track_format, lyrics FROM \"references\" ORDER BY id;"
        'DROP TABLE "references";'
        'ALTER TABLE "references_new" RENAME TO "references";'
        'CREATE INDEX IF NOT EXISTS idx_references_artist ON "references" (artist);'
        'CREATE INDEX IF NOT EXISTS idx_references_title  ON "references" (title);'
        'CREATE INDEX IF NOT EXISTS idx_references_slug   ON "references" (slug);'
        "COMMIT;"
    )


def init_db(db_path: str | Path) -> None:
    """Create the schema (idempotent). Called at server startup."""
    conn = connect(db_path)
    try:
        conn.commit()
    finally:
        conn.close()


def slugify(*parts: str) -> str:
    """Build a URL-safe slug from the artist and title."""
    s = " ".join(p for p in parts if p).strip().lower()
    s = re.sub(r"[^a-z0-9]+", "-", s).strip("-")
    return s or "reference"


def unique_slug(conn: sqlite3.Connection, artist: str, title: str) -> str:
    """A slug for artist+title, de-duplicated against existing slugs."""
    base = slugify(artist, title)
    slug = base
    n = 2
    while conn.execute(
        'SELECT 1 FROM "references" WHERE slug = ?', (slug,)
    ).fetchone():
        slug = f"{base}-{n}"
        n += 1
    return slug


def _duration_of(ref: dict[str, Any]) -> float:
    """The reference duration in seconds, defaulting to 0.0 if not numeric."""
    try:
        return float(ref.get("duration", 0.0))
    except (TypeError, ValueError):
        return 0.0


def _row_to_song(row: sqlite3.Row, with_reference: bool = False) -> dict[str, Any]:
    # Queries provide lightweight `has_track`/`has_lyrics` bools instead of
    # the track BLOB; `data`/`lyrics` are present for with_reference reads.
    keys = row.keys()
    has_track = (
        row["track"] is not None if "track" in keys else bool(row["has_track"])
    )
    has_lyrics = (
        row["lyrics"] is not None if "lyrics" in keys else bool(row["has_lyrics"])
    )
    out: dict[str, Any] = {
        # id is the integer primary key, stringified for a stable string API
        # (the web app and the session queue both treat ids as strings). slug
        # is the human-readable alias, kept for URLs and display.
        "id": str(row["id"]),
        "slug": row["slug"],
        "title": row["title"],
        "artist": row["artist"],
        "duration": row["duration"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "has_track": has_track,
        "track_format": row["track_format"],
        "has_lyrics": has_lyrics,
    }
    if with_reference:
        try:
            out["reference"] = json.loads(row["data"])
        except json.JSONDecodeError:
            raise HTTPException(
                status_code=500, detail="stored reference is not valid JSON"
            ) from None
        raw_lyrics = row["lyrics"]
        if raw_lyrics is not None:
            try:
                out["lyrics"] = json.loads(raw_lyrics)
            except json.JSONDecodeError:
                out["lyrics"] = None
    return out


class SongPayload(BaseModel):
    """Body for create/update: the song identity plus the reference JSON.

    On create, an optional base64 backing track may be included. On update
    only title/artist/reference change — the track is managed by the
    dedicated /track endpoint so editing notes never wipes it.
    """

    title: str = Field(..., min_length=1)
    artist: str = ""
    reference: dict[str, Any]
    track: str | None = None  # base64-encoded audio bytes (create only)
    track_format: str | None = None  # e.g. "wav", "mp3"
    lyrics: list[dict[str, Any]] | None = None  # timestamped lyrics (create only)

    @field_validator("reference")
    @classmethod
    def _reference_size(cls, v: dict[str, Any]) -> dict[str, Any]:
        if len(json.dumps(v, separators=(",", ":"))) > MAX_REFERENCE_JSON_BYTES:
            raise ValueError("reference payload is too large")
        return v

    @field_validator("lyrics")
    @classmethod
    def _lyrics_size(cls, v: list[dict[str, Any]] | None) -> list[dict[str, Any]] | None:
        if v is not None and len(json.dumps(v, separators=(",", ":"))) > MAX_LYRICS_JSON_BYTES:
            raise ValueError("lyrics payload is too large")
        return v

    @field_validator("track")
    @classmethod
    def _track_size(cls, v: str | None) -> str | None:
        if v is not None and _b64_decoded_len(v) > MAX_TRACK_BYTES:
            raise ValueError("backing track is too large")
        return v


class TrackPayload(BaseModel):
    """Body for uploading a backing track: base64 audio + its format."""

    track: str
    track_format: str = "wav"

    @field_validator("track")
    @classmethod
    def _track_size(cls, v: str) -> str:
        if _b64_decoded_len(v) > MAX_TRACK_BYTES:
            raise ValueError("backing track is too large")
        return v


class ExtractJobPayload(BaseModel):
    """Body for submitting a YouTube->reference extraction job."""

    url: str = Field(..., min_length=1)


# track_format -> Content-Type for the /track endpoint.
_MEDIA = {
    "wav": "audio/wav",
    "mp3": "audio/mpeg",
    "ogg": "audio/ogg",
    "flac": "audio/flac",
    "m4a": "audio/mp4",
}

# API payload limits (the API is unauthenticated — a hostile client must not
# be able to exhaust server memory). The Content-Length guard rejects whole
# bodies above MAX_BODY_BYTES before they are read; the field validators cap
# the individual fields so a large-but-under-limit body still can't carry a
# huge track/reference. A 10-minute song's reference is ~150 KB and its
# 192-kbps MP3 backing track ~14 MB, so these caps are generous for any
# legitimate song (the 10-minute job limit applies to YouTube extracts).
MAX_BODY_BYTES = 512 * 1024 * 1024  # whole request body
MAX_TRACK_BYTES = 256 * 1024 * 1024  # decoded backing track
MAX_REFERENCE_JSON_BYTES = 10 * 1024 * 1024  # reference payload
MAX_LYRICS_JSON_BYTES = 1024 * 1024  # timestamped lyrics


def _decode_track(b64: str | None) -> bytes | None:
    if b64 is None:
        return None
    return base64.b64decode(b64)


def _b64_decoded_len(b64: str) -> int:
    """Upper bound on len(base64.b64decode(b64)) without decoding."""
    return len(b64) * 3 // 4


def _parse_range(header: str, length: int) -> tuple[int, int] | None:
    """Parse a single ``bytes=start-end`` Range header.

    Returns the inclusive (start, end) byte range, or None if the header
    is malformed (caller serves the full body). Raises ValueError if the
    range is syntactically valid but unsatisfiable (start >= length).
    """
    if not header.startswith("bytes="):
        return None
    spec = header[6:].strip()
    if "," in spec or "-" not in spec:
        return None
    start_s, end_s = spec.split("-", 1)
    try:
        if start_s == "":
            suffix = int(end_s)
            if suffix <= 0:
                return None
            start = max(0, length - suffix)
            end = length - 1
        else:
            start = int(start_s)
            end = int(end_s) if end_s else length - 1
    except ValueError:
        return None
    if start < 0 or end < start:
        return None
    if start >= length:
        raise ValueError("range not satisfiable")
    return start, min(end, length - 1)


def _body_too_large(request: Request) -> bool:
    """True if the request declares a body above MAX_BODY_BYTES."""
    cl = request.headers.get("content-length")
    if cl is None:
        return False
    try:
        return int(cl) > MAX_BODY_BYTES
    except ValueError:
        return False


def _resolve_row(
    conn: sqlite3.Connection, ref_id: str, columns: str = "song"
) -> sqlite3.Row | None:
    """Look up a row by integer id, falling back to the slug alias.

    Both forms are accepted so URLs can stay human-readable
    (``/api/references/the-beatles-let-it-be`` as well as ``/api/references/1``).
    ``columns`` selects a literal projection: ``"id"`` (existence only, no
    track BLOB), ``"song"`` (metadata + reference, no track BLOB), or ``"*``.
    """
    if columns == "id":
        if ref_id.isdigit():
            row = conn.execute(
                'SELECT id, slug FROM "references" WHERE id = ?', (int(ref_id),)
            ).fetchone()
            if row is not None:
                return row
        return conn.execute(
            'SELECT id, slug FROM "references" WHERE slug = ?', (ref_id,)
        ).fetchone()
    if columns == "song":
        if ref_id.isdigit():
            row = conn.execute(
                'SELECT id, slug, title, artist, duration, created_at, '
                'updated_at, (track IS NOT NULL) AS has_track, track_format, '
                '(lyrics IS NOT NULL) AS has_lyrics, data, lyrics '
                'FROM "references" WHERE id = ?',
                (int(ref_id),),
            ).fetchone()
            if row is not None:
                return row
        return conn.execute(
            'SELECT id, slug, title, artist, duration, created_at, '
            'updated_at, (track IS NOT NULL) AS has_track, track_format, '
            '(lyrics IS NOT NULL) AS has_lyrics, data, lyrics '
            'FROM "references" WHERE slug = ?',
            (ref_id,),
        ).fetchone()
    if ref_id.isdigit():
        row = conn.execute(
            'SELECT * FROM "references" WHERE id = ?', (int(ref_id),)
        ).fetchone()
        if row is not None:
            return row
    return conn.execute(
        'SELECT * FROM "references" WHERE slug = ?', (ref_id,)
    ).fetchone()


def _fetch_row(
    conn: sqlite3.Connection, ref_id: str, columns: str = "song"
) -> sqlite3.Row:
    row = _resolve_row(conn, ref_id, columns)
    if row is None:
        raise KeyError(ref_id)
    return row


def upsert_song(
    conn: sqlite3.Connection,
    *,
    title: str,
    artist: str,
    reference: dict[str, Any],
    track: bytes | None = None,
    track_format: str | None = None,
    lyrics: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Insert or update a song (matched by title+artist) with its reference and
    optional backing track + lyrics. Returns the stored song (with reference).

    Used by the API create/update endpoints and by ``karaoke extract --db``.
    Updating without a ``track``/``lyrics`` leaves any existing one untouched.
    """
    now = now_iso()
    duration = _duration_of(reference)
    data = json.dumps(reference)
    lyrics_json = json.dumps(lyrics) if lyrics is not None else None
    existing = conn.execute(
        'SELECT id FROM "references" WHERE title = ? AND artist = ?',
        (title, artist),
    ).fetchone()
    if existing is not None:
        ref_id = str(existing["id"])
        # Update only the fields that are provided, so an update without a
        # track/lyrics leaves any existing one intact.
        if track is not None and lyrics_json is not None:
            conn.execute(
                "UPDATE \"references\" SET title=?, artist=?, duration=?, "
                "updated_at=?, data=?, track=?, track_format=?, lyrics=? WHERE id=?",
                (
                    title,
                    artist,
                    duration,
                    now,
                    data,
                    track,
                    track_format,
                    lyrics_json,
                    ref_id,
                ),
            )
        elif track is not None:
            conn.execute(
                "UPDATE \"references\" SET title=?, artist=?, duration=?, "
                "updated_at=?, data=?, track=?, track_format=? WHERE id=?",
                (title, artist, duration, now, data, track, track_format, ref_id),
            )
        elif lyrics_json is not None:
            conn.execute(
                "UPDATE \"references\" SET title=?, artist=?, duration=?, "
                "updated_at=?, data=?, lyrics=? WHERE id=?",
                (title, artist, duration, now, data, lyrics_json, ref_id),
            )
        else:
            conn.execute(
                "UPDATE \"references\" SET title=?, artist=?, duration=?, "
                "updated_at=?, data=? WHERE id=?",
                (title, artist, duration, now, data, ref_id),
            )
    else:
        slug = unique_slug(conn, artist, title)
        cur = conn.execute(
            "INSERT INTO \"references\" (slug, title, artist, duration, "
            "created_at, updated_at, data, track, track_format, lyrics) "
            "VALUES (?,?,?,?,?,?,?,?,?,?)",
            (
                slug,
                title,
                artist,
                duration,
                now,
                now,
                data,
                track,
                track_format,
                lyrics_json,
            ),
        )
        ref_id = str(cur.lastrowid)
    conn.commit()
    return _row_to_song(_fetch_row(conn, ref_id), with_reference=True)


def create_app(db_path: str | Path) -> FastAPI:
    # One connection for the whole app: connect() runs the schema check +
    # migrations every call, which is 4+ round-trips per request on a large
    # DB. The lock serializes access (FastAPI runs sync endpoints on a
    # thread pool; a sqlite3 connection is not safe for concurrent use).
    db_file = Path(db_path)
    db_conn = connect(db_file)
    db_lock = threading.Lock()

    @asynccontextmanager
    async def _lifespan(_app: FastAPI) -> AsyncIterator[None]:
        yield
        db_conn.close()

    app = FastAPI(title="Karaoke references", version="1", lifespan=_lifespan)

    @app.middleware("http")
    async def _limit_body(request: Request, call_next):
        # Reject oversized bodies before Starlette reads them into memory.
        # (Browsers always send Content-Length for fetch bodies; chunked
        # uploads without one are not a realistic client here.)
        if _body_too_large(request):
            return JSONResponse(
                status_code=413,
                content={"detail": "request body too large"},
            )
        return await call_next(request)

    # CORS: no cross-origin access by default. Every supported deployment is
    # same-origin — the single-process server serves web/dist next to the
    # API, the LAN phone/host setup puts each page and its API on the same
    # listener, and the Vite dev server proxies /api + /ws. Cross-origin is
    # only needed when the UI is hosted on a separate origin (e.g. a static
    # host), which opts in explicitly via KARAOKE_CORS_ORIGINS
    # (comma-separated). (The old default of "*" let any website a user
    # visited read/modify the library cross-origin — the API has no
    # authentication.)
    _cors_env = os.environ.get("KARAOKE_CORS_ORIGINS")
    if _cors_env is not None:
        cors_origins = [o.strip() for o in _cors_env.split(",") if o.strip()]
    else:
        cors_origins = []
    app.add_middleware(
        CORSMiddleware,
        allow_origins=cors_origins,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    def get_db() -> Iterator[sqlite3.Connection]:
        with db_lock:
            yield db_conn

    def fetch(conn: sqlite3.Connection, ref_id: str) -> sqlite3.Row:
        # "song" projection: metadata + reference, never the track BLOB.
        row = _resolve_row(conn, ref_id, "song")
        if row is None:
            raise HTTPException(status_code=404, detail="reference not found")
        return row

    def fetch_id(conn: sqlite3.Connection, ref_id: str) -> sqlite3.Row:
        # Existence check only: id/slug, no BLOB, no reference payload.
        row = _resolve_row(conn, ref_id, "id")
        if row is None:
            raise HTTPException(status_code=404, detail="reference not found")
        return row

    # Jackbox-style sessions: a shared, server-authoritative state channel
    # between the host (the singer's machine) and phone remotes. Any member
    # can send a command; the server applies it and broadcasts the new state
    # to everyone. The host reconciles state into real playback.
    sessions = SessionManager()

    # YouTube -> reference extraction jobs (queued, processed one at a time).
    # Share the app's connection + lock so jobs don't open a second,
    # unserialized connection per job (see YouTubeExtractor._store).
    extractor = YouTubeExtractor(db_file, conn=db_conn, lock=db_lock)

    @app.websocket("/ws/session/{code}")
    async def ws_session(ws: WebSocket, code: str):
        await ws.accept()
        sess = sessions.get(code)
        sess.members.add(ws)
        try:
            # Send the current state on join.
            await ws.send_text(
                json.dumps({"type": "state", "state": sess.state.to_dict()})
            )
            while True:
                text = await ws.receive_text()
                cmd, song_id, queue, value = parse_command(text)
                if cmd and sess.apply(cmd, song_id, queue, value):
                    await sess.broadcast()
        except WebSocketDisconnect:
            pass
        finally:
            sess.members.discard(ws)
            sessions.drop_if_empty(code)

    @app.get("/api/references")
    def list_references(db: sqlite3.Connection = Depends(get_db)):
        rows = db.execute(
            "SELECT id, slug, title, artist, duration, created_at, updated_at, "
            "(track IS NOT NULL) AS has_track, track_format, "
            "(lyrics IS NOT NULL) AS has_lyrics "
            'FROM "references" ORDER BY artist, title'
        ).fetchall()
        return [_row_to_song(r) for r in rows]

    @app.get("/api/references/{ref_id}")
    def get_reference(ref_id: str, db: sqlite3.Connection = Depends(get_db)):
        return _row_to_song(fetch(db, ref_id), with_reference=True)

    @app.post("/api/references", status_code=201)
    def create_reference(
        payload: SongPayload, db: sqlite3.Connection = Depends(get_db)
    ):
        # Idempotent by title+artist (same contract as `karaoke extract --db`
        # and the YouTube job path): re-POSTing an existing title+artist
        # updates the existing row instead of creating a duplicate.
        return upsert_song(
            db,
            title=payload.title,
            artist=payload.artist,
            reference=payload.reference,
            track=_decode_track(payload.track),
            track_format=payload.track_format,
            lyrics=payload.lyrics,
        )

    @app.put("/api/references/{ref_id}")
    def update_reference(
        ref_id: str, payload: SongPayload, db: sqlite3.Connection = Depends(get_db)
    ):
        row = fetch_id(db, ref_id)  # 404 if missing
        now = now_iso()
        duration = _duration_of(payload.reference)
        # The lyrics are edited alongside the notes in the web app; persist them
        # when present. A payload without lyrics leaves the stored ones intact.
        # WHERE id = row["id"]: ref_id may be the slug alias, which an
        # INTEGER-column comparison would not match.
        if payload.lyrics is not None:
            db.execute(
                'UPDATE "references" '
                "SET title = ?, artist = ?, duration = ?, updated_at = ?, data = ?, "
                "lyrics = ? WHERE id = ?",
                (
                    payload.title,
                    payload.artist,
                    duration,
                    now,
                    json.dumps(payload.reference),
                    json.dumps(payload.lyrics),
                    row["id"],
                ),
            )
        else:
            db.execute(
                'UPDATE "references" '
                "SET title = ?, artist = ?, duration = ?, updated_at = ?, data = ? "
                "WHERE id = ?",
                (
                    payload.title,
                    payload.artist,
                    duration,
                    now,
                    json.dumps(payload.reference),
                    row["id"],
                ),
            )
        db.commit()
        return _row_to_song(_fetch_row(db, str(row["id"])), with_reference=True)

    @app.delete("/api/references/{ref_id}", status_code=204)
    def delete_reference(ref_id: str, db: sqlite3.Connection = Depends(get_db)):
        row = fetch_id(db, ref_id)  # 404 if missing
        db.execute('DELETE FROM "references" WHERE id = ?', (row["id"],))
        db.commit()
        return None

    @app.get("/api/references/{ref_id}/track")
    def get_track(
        ref_id: str,
        request: Request,
        db: sqlite3.Connection = Depends(get_db),
    ):
        id_row = fetch_id(db, ref_id)
        row = db.execute(
            'SELECT track, track_format FROM "references" WHERE id = ?',
            (id_row["id"],),
        ).fetchone()
        if row is None or row["track"] is None:
            raise HTTPException(status_code=404, detail="no backing track")
        data = bytes(row["track"])
        fmt = (row["track_format"] or "wav").lower()
        etag = '"' + hashlib.sha256(data).hexdigest() + '"'
        headers = {
            "ETag": etag,
            "Accept-Ranges": "bytes",
            "Cache-Control": "public, max-age=3600, must-revalidate",
        }
        inm = request.headers.get("if-none-match", "")
        candidates = [c.strip().removeprefix("W/") for c in inm.split(",")]
        if "*" in candidates or etag in candidates:
            return Response(status_code=304, headers=headers)
        range_header = request.headers.get("range")
        if range_header and request.headers.get("if-range", etag) == etag:
            try:
                parsed = _parse_range(range_header, len(data))
            except ValueError:
                return Response(
                    status_code=416,
                    headers={**headers, "Content-Range": f"bytes */{len(data)}"},
                )
            if parsed is not None:
                start, end = parsed
                return Response(
                    content=data[start : end + 1],
                    status_code=206,
                    media_type=_MEDIA.get(fmt, "application/octet-stream"),
                    headers={
                        **headers,
                        "Content-Range": f"bytes {start}-{end}/{len(data)}",
                        "Content-Length": str(end - start + 1),
                    },
                )
        return Response(
            content=data,
            media_type=_MEDIA.get(fmt, "application/octet-stream"),
            headers={**headers, "Content-Length": str(len(data))},
        )

    @app.put("/api/references/{ref_id}/track")
    def update_track(
        ref_id: str, payload: TrackPayload, db: sqlite3.Connection = Depends(get_db)
    ):
        row = fetch_id(db, ref_id)  # 404 if missing
        now = now_iso()
        db.execute(
            'UPDATE "references" SET track = ?, track_format = ?, updated_at = ? '
            "WHERE id = ?",
            (_decode_track(payload.track), payload.track_format, now, row["id"]),
        )
        db.commit()
        return _row_to_song(_fetch_row(db, str(row["id"])))

    @app.delete("/api/references/{ref_id}/track", status_code=204)
    def delete_track(ref_id: str, db: sqlite3.Connection = Depends(get_db)):
        row = fetch_id(db, ref_id)  # 404 if missing
        now = now_iso()
        db.execute(
            'UPDATE "references" SET track = NULL, track_format = NULL, '
            "updated_at = ? WHERE id = ?",
            (now, row["id"]),
        )
        db.commit()
        return None

    # --- YouTube -> reference extraction jobs (queued, one at a time) ---

    @app.post("/api/extract-jobs", status_code=202)
    def submit_extract_job(payload: ExtractJobPayload):
        try:
            job = extractor.submit(payload.url)
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e)) from e
        return job.to_dict()

    @app.get("/api/extract-jobs")
    def list_extract_jobs():
        return [j.to_dict() for j in extractor.list_jobs()]

    @app.get("/api/extract-jobs/{job_id}")
    def get_extract_job(job_id: str):
        job = extractor.get(job_id)
        if job is None:
            raise HTTPException(status_code=404, detail="job not found")
        return job.to_dict()

    # Serve the built web app (web/dist) at / if it exists, so a single
    # process can host both the API and the UI. Registered last so the
    # /api/* routes above take precedence.
    dist = Path(__file__).resolve().parents[2] / "web" / "dist"
    if dist.is_dir():
        app.mount("/", StaticFiles(directory=str(dist), html=True), name="static")

    return app


def main() -> None:
    import argparse

    import uvicorn

    parser = argparse.ArgumentParser(
        prog="karaoke-serve", description="Serve stored karaoke references"
    )
    parser.add_argument("--db", default="karaoke.db", help="SQLite database path")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument(
        "--ssl-certfile",
        default=None,
        help="TLS certificate file; enables HTTPS. Needed for microphone "
        "access from a non-localhost origin (browsers block getUserMedia "
        "over plain http://).",
    )
    parser.add_argument(
        "--ssl-keyfile",
        default=None,
        help="TLS private key file (used together with --ssl-certfile).",
    )
    args = parser.parse_args()

    init_db(args.db)
    app = create_app(args.db)
    uvicorn.run(
        app,
        host=args.host,
        port=args.port,
        ssl_certfile=args.ssl_certfile,
        ssl_keyfile=args.ssl_keyfile,
    )
