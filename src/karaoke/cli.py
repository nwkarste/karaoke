"""Command-line interface: karaoke extract SONG [options]."""
from __future__ import annotations

import argparse
import sys
from collections.abc import Sequence
from pathlib import Path


def _cmd_extract(args: argparse.Namespace) -> int:
    from .extract import extract
    from .plot import plot_reference

    song = Path(args.song)
    if not song.exists():
        print(f"error: {song} not found", file=sys.stderr)
        return 1

    out = Path(args.out) if args.out else song.with_suffix(".ref.json")
    try:
        ref = extract(
            song,
            model=args.model,
            voicing_threshold=args.voicing,
            separate=not args.no_separate,
            save_vocals=args.vocals_out,
            save_instrumental=args.instrumental_out,
            energy_threshold_frac=args.energy_threshold,
            min_frames=args.min_frames,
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
    ref.save(out)
    print(f"wrote {out}  ({len(ref.notes)} notes, {ref.duration:.1f}s)")

    if args.plot:
        png = Path(args.plot) if args.plot != "auto" else out.with_suffix(".png")
        plot_reference(ref, str(png))
        print(f"wrote {png}")
    return 0


def _cmd_serve(args: argparse.Namespace) -> int:
    from .server import create_app, init_db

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
        default=0.5,
        help="voicing probability threshold (default: 0.5; raise to drop more "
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
        "--plot",
        nargs="?",
        const="auto",
        default=None,
        help="save a pitch-curve preview PNG (optionally to a path)",
    )
    ex.set_defaults(func=_cmd_extract)

    sv = sub.add_parser(
        "serve", help="serve stored references over HTTP (FastAPI + SQLite)"
    )
    sv.add_argument("--db", default="karaoke.db", help="SQLite database path")
    sv.add_argument("--host", default="127.0.0.1", help="bind address")
    sv.add_argument("--port", type=int, default=8000, help="bind port")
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
