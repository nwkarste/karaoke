"""Command-line interface: karaoke extract SONG [options]."""
from __future__ import annotations

import argparse
import logging
import os
import sys
import tempfile
from collections.abc import Sequence
from pathlib import Path


def _generate_lyrics(song: Path) -> list[dict] | None:
    """Generate timestamped lyrics for `song` (faster-whisper).

    Runs Whisper on the ORIGINAL mix with temperature=0.0 (deterministic,
    no fallback). Instrumental hallucinations are filtered in transcribe()
    (placeholder lines, over-long lines, punctuation-only lines).

    Returns the list of {start, end, text} lines, or None on any failure
    (lyrics are optional — a failure is not fatal).
    """
    from .transcribe import transcribe

    print("generating lyrics (faster-whisper)…")
    try:
        lyrics = transcribe(str(song))
        print(f"lyrics ready ({len(lyrics)} lines)")
        return lyrics
    except ImportError as e:
        print(
            f"warning: faster-whisper is not installed ({e}). "
            "Install it with: pip install 'karaoke[extract]'. "
            "Continuing without lyrics.",
            file=sys.stderr,
        )
    except Exception as e:  # lyrics are optional
        print(f"warning: lyrics failed: {e}", file=sys.stderr)
    return None


def _audio_duration(path: Path) -> float | None:
    """The file's duration in seconds (cheap header read), or None."""
    try:
        import soundfile as sf

        return float(sf.info(str(path)).duration)
    except Exception:
        return None


def _cmd_extract(args: argparse.Namespace) -> int:
    from .extract import extract
    from .plot import plot_reference
    from .tracking import load_track

    song = Path(args.song)
    if not song.exists():
        print(f"error: {song} not found", file=sys.stderr)
        return 1

    # Where the instrumental WAV lands so it can be read back for --db.
    instrumental_out = args.instrumental_out
    if args.db and not args.no_separate and not instrumental_out:
        fd, instrumental_out = tempfile.mkstemp(suffix=".wav")
        os.close(fd)

    # Optional lyrics. Three modes (same contract as the web YouTube path):
    #   whisper — faster-whisper on the original mix (default; instrumental
    #             hallucinations are filtered in transcribe());
    #   online  — official synced lyrics from LRCLIB, looked up by
    #             --artist/--title (or the filename). UNVERIFIED: no local
    #             transcription to check it against, so a wrong-song match
    #             is possible when the metadata is unreliable;
    #   both    — whisper first, then LRCLIB; the online sheet is accepted
    #             ONLY when verified against the transcription (a high
    #             fraction of transcribed words must appear in it).
    # Lyrics drive the lyrics-aware note gating and are stored with --db.
    lyrics: list[dict] | None = None
    # The matched LRCLIB entry, when a verified online match was accepted
    # (canonical artist/title — the filename is often just as unreliable).
    lyrics_meta: dict | None = None
    if args.lyrics:
        if args.lyrics == "whisper":
            lyrics = _generate_lyrics(song)
            if lyrics:
                print(f"lyrics ready ({len(lyrics)} lines, source=whisper)")
        else:
            from .lyrics_online import fetch_lyrics, parse_candidates, select_lyrics

            # The filename is often "Artist - Title" — parse it into lookup
            # candidates; --artist (when given) is a better artist guess.
            cands = parse_candidates(song.stem, args.artist or "")
            duration = _audio_duration(song)
            if args.lyrics == "online":
                match = fetch_lyrics(cands, duration=duration)
                lyrics = match[0] if match else None
                if lyrics:
                    print(
                        f"lyrics ready ({len(lyrics)} lines, source=lrclib, "
                        "unverified)"
                    )
                else:
                    print(
                        "warning: no online lyrics found for this song",
                        file=sys.stderr,
                    )
            else:  # "both" — verified online, whisper fallback
                whisper_lines = _generate_lyrics(song)
                lyrics, source, lyrics_meta = select_lyrics(
                    whisper_lines, cands, duration=duration
                )
                if lyrics:
                    print(f"lyrics ready ({len(lyrics)} lines, source={source})")
                else:
                    print(
                        "warning: no lyrics available (whisper failed and no "
                        "verified online match)",
                        file=sys.stderr,
                    )

    try:
        ref = extract(
            song,
            model=args.model,
            voicing_threshold=args.voicing,
            separate=not args.no_separate,
            save_vocals=args.vocals_out,
            save_instrumental=instrumental_out,
            energy_threshold_frac=args.energy_threshold,
            min_frames=args.min_frames,
            lyrics=lyrics,
            on_progress=print,
        )
    except ModuleNotFoundError as e:
        missing = e.name or "a required module"
        print(
            f"error: missing module '{missing}'. "
            "Install the extraction dependencies with: pip install 'karaoke[extract]'",
            file=sys.stderr,
        )
        return 1

    # Cross-check: drop phantom lyric lines that have no corresponding notes
    # (e.g. Whisper hallucinating words over an instrumental intro where
    # CREPE detected no pitched vocal content).
    if lyrics:
        from .postprocess import filter_lyrics_by_notes

        before = len(lyrics)
        lyrics = filter_lyrics_by_notes(lyrics, ref.notes)
        if len(lyrics) < before:
            print(f"lyric cross-check: {before} -> {len(lyrics)} lines")

    # Reference file (skipped when the user only wants --db).
    if args.out is not None or args.db is None:
        out = Path(args.out) if args.out else song.with_suffix(".ref.json")
        ref.save(out)
        print(f"wrote {out}  ({len(ref.notes)} notes, {ref.duration:.1f}s)")

    if args.plot:
        base = Path(args.out) if args.out else song
        png = Path(args.plot) if args.plot != "auto" else base.with_suffix(".png")
        plot_reference(ref, str(png))
        print(f"wrote {png}")

    # Write directly into the database (reference + instrumental).
    if args.db:
        track_bytes = None
        track_format = None
        if instrumental_out and Path(instrumental_out).exists():
            # Store the instrumental as MP3 (WAV is ~10x larger; the playlist
            # can grow). load_track falls back to WAV if ffmpeg is unavailable.
            track = load_track(instrumental_out)
            if track:
                track_bytes, track_format = track
        # A verified online match carries canonical artist/title — prefer
        # it over the filename when the user didn't give explicit values
        # (LRCLIB entries use camelCase field names).
        meta_title = (lyrics_meta or {}).get("trackName")
        meta_artist = (lyrics_meta or {}).get("artistName")
        title = args.title or meta_title or song.stem
        artist = args.artist or meta_artist or ""
        from .server import connect, upsert_song

        conn = connect(args.db)
        try:
            row = upsert_song(
                conn,
                title=title,
                artist=artist,
                reference=ref.to_dict(),
                track=track_bytes,
                track_format=track_format,
                lyrics=lyrics,
            )
        finally:
            conn.close()
        if instrumental_out and not args.instrumental_out:
            Path(instrumental_out).unlink(missing_ok=True)
        track_txt = "with track" if track_bytes else "no track"
        print(
            f"saved to {args.db}: {row['id']}  "
            f"({len(ref.notes)} notes, {ref.duration:.1f}s, {track_txt})"
        )
    return 0


def _serve_dual(uvicorn, app, args: argparse.Namespace) -> int:
    """Serve the app on BOTH plain HTTP (phones) and HTTPS (host/mic).

    A single uvicorn server (one event loop, so all session state is shared)
    runs on an internal localhost port. Two lightweight TCP proxies sit in
    front: a plain-HTTP one (phones, no cert) and a TLS-terminating one
    (host, mic). Both forward bytes to the internal server, so phones and the
    host reach the same session state.
    """
    import asyncio
    import contextlib
    import socket
    import ssl
    import threading

    # A free internal port for the real (single-loop) uvicorn server.
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        internal_port = probe.getsockname()[1]
    internal_host = "127.0.0.1"

    ssl_ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ssl_ctx.load_cert_chain(args.ssl_certfile, args.ssl_keyfile)

    # The real server, in its own thread + loop (owns all session state).
    uv_thread = threading.Thread(
        target=uvicorn.run,
        kwargs={
            "app": app,
            "host": internal_host,
            "port": internal_port,
            "log_level": "warning",
        },
        daemon=True,
    )
    uv_thread.start()

    async def bridge(src, dst) -> None:
        with contextlib.suppress(Exception):
            while True:
                data = await src.read(65536)
                if not data:
                    break
                dst.write(data)
                await dst.drain()
        with contextlib.suppress(Exception):
            dst.close()

    async def handle(client_reader, client_writer) -> None:
        internal_reader, internal_writer = await asyncio.open_connection(
            internal_host, internal_port
        )
        try:
            await asyncio.gather(
                bridge(client_reader, internal_writer),
                bridge(internal_reader, client_writer),
            )
        finally:
            for w in (client_writer, internal_writer):
                with contextlib.suppress(Exception):
                    w.close()

    async def run_proxies() -> None:
        http_srv = await asyncio.start_server(
            lambda r, w: handle(r, w), args.host, args.port
        )
        https_srv = await asyncio.start_server(
            lambda r, w: handle(r, w), args.host, args.https_port, ssl=ssl_ctx
        )
        print(
            f"phones: http://{args.host}:{args.port}   "
            f"host: https://{args.host}:{args.https_port}"
        )
        print(f"(uvicorn internal on {internal_host}:{internal_port})")
        try:
            await asyncio.gather(
                http_srv.serve_forever(), https_srv.serve_forever()
            )
        finally:
            http_srv.close()
            https_srv.close()

    with contextlib.suppress(KeyboardInterrupt):
        asyncio.run(run_proxies())
    return 0


def _cmd_serve(args: argparse.Namespace) -> int:
    from .server import create_app, init_db

    # Show the extraction pipeline's step-by-step logs (karaoke.yt_extract).
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")

    try:
        import uvicorn
    except ModuleNotFoundError:
        print(
            "error: missing module 'uvicorn'. "
            "Install the server dependencies with: pip install 'karaoke[serve]'",
            file=sys.stderr,
        )
        return 1

    init_db(args.db)
    app = create_app(args.db)

    if args.https_port is not None:
        if not (args.ssl_certfile and args.ssl_keyfile):
            print(
                "error: --https-port requires --ssl-certfile and --ssl-keyfile",
                file=sys.stderr,
            )
            return 1
        return _serve_dual(uvicorn, app, args)

    scheme = "https" if args.ssl_certfile else "http"
    print(
        f"serving karaoke references on {scheme}://{args.host}:{args.port} "
        f"(db: {args.db})"
    )
    uvicorn.run(
        app,
        host=args.host,
        port=args.port,
        ssl_certfile=args.ssl_certfile,
        ssl_keyfile=args.ssl_keyfile,
    )
    return 0


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="karaoke", description="Karaoke pitch-reference tooling"
    )
    sub = parser.add_subparsers(dest="cmd", required=True)

    ex = sub.add_parser("extract", help="extract vocal pitches from a song")
    ex.add_argument("song", help="input song file (mp3/wav/flac/...)")
    ex.add_argument(
        "-o",
        "--out",
        default=None,
        help="output reference .json (default: <song>.ref.json)",
    )
    ex.add_argument(
        "--model",
        choices=["tiny", "small", "medium", "large", "full"],
        default="full",
        help="CREPE model capacity (default: full; use small for speed)",
    )
    ex.add_argument(
        "--no-separate",
        action="store_true",
        help="treat the input as vocal-only (a-cappella)",
    )
    ex.add_argument(
        "--vocals-out",
        default=None,
        help="also save the separated vocal stem (.wav)",
    )
    ex.add_argument(
        "--instrumental-out",
        default=None,
        help="also save the instrumental (vocals-removed) backing track (.wav)",
    )
    ex.add_argument(
        "--voicing",
        type=float,
        default=0.75,
        help="voicing probability threshold (default: 0.75; raise to drop more "
        "low-confidence notes)",
    )
    ex.add_argument(
        "--energy-threshold",
        type=float,
        default=0.01,
        help="energy gate: fraction of peak RMS below which frames are "
        "dropped (default: 0.01; raise to drop more quiet notes)",
    )
    ex.add_argument(
        "--min-frames",
        type=int,
        default=3,
        help="minimum note length in frames (default: 3; raise to drop short "
        "blips)",
    )
    ex.add_argument(
        "--lyrics",
        nargs="?",
        const="whisper",
        default=None,
        choices=["whisper", "online", "both"],
        help="timestamped lyrics for lyrics-aware note gating (stricter "
        "outside the lyric timings); also stored when --db is used. Modes: "
        "whisper (bare --lyrics; faster-whisper on the audio, same as the "
        "web YouTube path), online (official synced lyrics from LRCLIB, "
        "looked up by --artist/--title or the filename — unverified), both "
        "(whisper first, LRCLIB accepted only when verified against the "
        "transcription)",
    )
    ex.add_argument(
        "--plot",
        nargs="?",
        const="auto",
        default=None,
        help="save a pitch-curve preview PNG (optionally to a path)",
    )
    ex.add_argument(
        "--db",
        default=None,
        help="write the reference (and the instrumental) directly into this "
        "SQLite database (the one karaoke serve uses)",
    )
    ex.add_argument(
        "--title",
        default=None,
        help="song title for --db (default: the input filename)",
    )
    ex.add_argument(
        "--artist",
        default=None,
        help="song artist for --db (default: empty)",
    )
    ex.set_defaults(func=_cmd_extract)

    sv = sub.add_parser(
        "serve", help="serve stored references over HTTP (FastAPI + SQLite)"
    )
    sv.add_argument("--db", default="karaoke.db", help="SQLite database path")
    sv.add_argument("--host", default="127.0.0.1", help="bind address")
    sv.add_argument("--port", type=int, default=8000, help="bind port")
    sv.add_argument(
        "--https-port",
        type=int,
        default=None,
        help="Also serve HTTPS on this port (for the host/mic) while --port "
        "stays plain HTTP (for phones, which reject self-signed certs). "
        "Requires --ssl-certfile and --ssl-keyfile. Both listeners share the "
        "same session state.",
    )
    sv.add_argument(
        "--ssl-certfile",
        default=None,
        help="TLS certificate file; enables HTTPS (needed for microphone "
        "access from a non-localhost origin)",
    )
    sv.add_argument(
        "--ssl-keyfile",
        default=None,
        help="TLS private key file (used with --ssl-certfile)",
    )
    sv.set_defaults(func=_cmd_serve)

    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
