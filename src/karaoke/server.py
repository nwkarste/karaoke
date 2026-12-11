"""FastAPI server exposing stored karaoke references over SQLite.

The client-side web app loads and saves references through this API so the
same song library is reachable from any machine that can reach the server.

The reference payload is stored verbatim in the ``data`` column (the same
JSON the extractor writes and the web app parses). ``title``/``artist``/
``duration`` are mirrored as columns for listing and search; the slug ``id``
is derived from artist+title for clean, stable URLs.
"""
from __future__ import annotations

import json
import os
import re
import sqlite3
from collections.abc import Iterator
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

SCHEMA = """
CREATE TABLE IF NOT EXISTS "references" (
  id          TEXT    PRIMARY KEY,
  title       TEXT    NOT NULL,
  artist      TEXT    NOT NULL DEFAULT '',
  duration    REAL    NOT NULL,
  created_at  TEXT    NOT NULL,
  updated_at  TEXT    NOT NULL,
  data        TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_references_artist ON "references" (artist);
CREATE INDEX IF NOT EXISTS idx_references_title  ON "references" (title);
"""


def connect(db_path: str | Path) -> sqlite3.Connection:
    """Open a connection (WAL mode) and ensure the schema exists."""
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.executescript(SCHEMA)
    return conn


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
    """A slug for artist+title, de-duplicated against existing ids."""
    base = slugify(artist, title)
    slug = base
    n = 2
    while conn.execute(
        'SELECT 1 FROM "references" WHERE id = ?', (slug,)
    ).fetchone():
        slug = f"{base}-{n}"
        n += 1
    return slug


def _now_iso() -> str:
    # timezone.utc (not datetime.UTC) for Python 3.10 compatibility.
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _duration_of(ref: dict[str, Any]) -> float:
    """The reference duration in seconds, defaulting to 0.0 if not numeric."""
    try:
        return float(ref.get("duration", 0.0))
    except (TypeError, ValueError):
        return 0.0


def _row_to_song(row: sqlite3.Row, with_reference: bool = False) -> dict[str, Any]:
    out: dict[str, Any] = {
        "id": row["id"],
        "title": row["title"],
        "artist": row["artist"],
        "duration": row["duration"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }
    if with_reference:
        try:
            out["reference"] = json.loads(row["data"])
        except json.JSONDecodeError:
            raise HTTPException(
                status_code=500, detail="stored reference is not valid JSON"
            ) from None
    return out


class SongPayload(BaseModel):
    """Body for create/update: the song identity plus the reference JSON."""

    title: str = Field(..., min_length=1)
    artist: str = ""
    reference: dict[str, Any]


def create_app(db_path: str | Path) -> FastAPI:
    app = FastAPI(title="Karaoke references", version="1")
    db_file = Path(db_path)

    # The web app is often served from a different origin than the API (the
    # Vite dev server, or a separate static host). Origins are configurable
    # via KARAOKE_CORS_ORIGINS (comma-separated); the "*" default is for local
    # development and should be restricted in production.
    _origins = os.environ.get("KARAOKE_CORS_ORIGINS", "*")
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[o.strip() for o in _origins.split(",") if o.strip()],
        allow_methods=["*"],
        allow_headers=["*"],
    )

    def get_db() -> Iterator[sqlite3.Connection]:
        conn = connect(db_file)
        try:
            yield conn
        finally:
            conn.close()

    def fetch(conn: sqlite3.Connection, ref_id: str) -> sqlite3.Row:
        row = conn.execute(
            'SELECT * FROM "references" WHERE id = ?', (ref_id,)
        ).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="reference not found")
        return row

    @app.get("/api/references")
    def list_references(db: sqlite3.Connection = Depends(get_db)):
        rows = db.execute(
            "SELECT id, title, artist, duration, created_at, updated_at "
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
        now = _now_iso()
        slug = unique_slug(db, payload.artist, payload.title)
        duration = _duration_of(payload.reference)
        db.execute(
            'INSERT INTO "references" '
            "(id, title, artist, duration, created_at, updated_at, data) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (
                slug,
                payload.title,
                payload.artist,
                duration,
                now,
                now,
                json.dumps(payload.reference),
            ),
        )
        db.commit()
        return _row_to_song(fetch(db, slug), with_reference=True)

    @app.put("/api/references/{ref_id}")
    def update_reference(
        ref_id: str, payload: SongPayload, db: sqlite3.Connection = Depends(get_db)
    ):
        fetch(db, ref_id)  # 404 if missing
        now = _now_iso()
        duration = _duration_of(payload.reference)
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
                ref_id,
            ),
        )
        db.commit()
        return _row_to_song(fetch(db, ref_id), with_reference=True)

    @app.delete("/api/references/{ref_id}", status_code=204)
    def delete_reference(ref_id: str, db: sqlite3.Connection = Depends(get_db)):
        cur = db.execute('DELETE FROM "references" WHERE id = ?', (ref_id,))
        db.commit()
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="reference not found")
        return None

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
