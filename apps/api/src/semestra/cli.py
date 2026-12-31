"""The `semestra` command. On Windows every child process that reads a file runs the top of this
module again (`modules/files/isolated.py`), so each command imports what it needs itself."""

import argparse
import json
import sys


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="semestra")
    sub = parser.add_subparsers(dest="command", required=True)

    dev = sub.add_parser("dev", help="run the API with auto-reload")
    dev.add_argument("--host", default="127.0.0.1")
    dev.add_argument("--port", type=int, default=8000)
    dev.add_argument("--no-migrate", action="store_true", help="skip the startup migration")

    serve = sub.add_parser("serve", help="run the API for production")
    serve.add_argument("--host", default="0.0.0.0")  # noqa: S104
    serve.add_argument("--port", type=int, default=8000)

    sub.add_parser("desktop", help="run the API for the desktop app, which starts it (M19)")

    backup = sub.add_parser("backup", help="back up the databases and stored files once")
    backup.add_argument("dest", nargs="?", help="target directory (default SEMESTRA_BACKUP_DIR)")
    backup.add_argument("--db-only", action="store_true", help="skip the stored-files mirror")

    sub.add_parser("openapi", help="print the OpenAPI schema as JSON")
    sub.add_parser("events", help="print the event types a browser can receive, as JSON")
    sub.add_parser("capabilities", help="print the MCP tools and prompts as JSON (docs site)")

    ocr = sub.add_parser("ocr-models", help="download the local OCR models (needs the ocr extra)")
    ocr.add_argument("--model", help="model pair (default SEMESTRA_LOCAL_OCR_MODEL)")
    ocr.add_argument("--all", action="store_true", help="every model pair users can pick")

    embedding = sub.add_parser(
        "embedding-models", help="download local search models and what runs them"
    )
    embedding.add_argument("--model", help="model (default SEMESTRA_LOCAL_EMBEDDING_MODEL)")
    embedding.add_argument("--all", action="store_true", help="every model users can pick")

    engine = sub.add_parser(
        "local-engine", help="download what runs local search models, for an image (CPU only)"
    )
    engine.add_argument("folder", help="where to (SEMESTRA_LOCAL_ENGINE_DIR)")

    check = sub.add_parser("check-sessions", help="list what went wrong in Sem conversations")
    check.add_argument("db", nargs="?", help="SQLite file (default: the configured database)")
    check.add_argument("--since", help="only sessions updated at or after this ISO date")

    args = parser.parse_args(argv)
    match args.command:
        case "dev":
            if not args.no_migrate:
                # Pulling new commits adds migrations; an unmigrated dev DB otherwise fails with
                # "no such table" in the job worker. Run once here, not in the reloading child.
                from alembic import command

                from semestra.core.upgrade import alembic_config

                command.upgrade(alembic_config(), "head")
            import uvicorn

            uvicorn.run(
                "semestra.main:create_app",
                factory=True,
                host=args.host,
                port=args.port,
                reload=True,
                proxy_headers=False,
            )
        case "serve":
            import uvicorn

            # The client address is read from X-Forwarded-For only by `client_ip`, as many hops as
            # SEMESTRA_TRUSTED_PROXY_HOPS says; uvicorn's own rewriting (on by default, trusting
            # FORWARDED_ALLOW_IPS) stays off so there is one rule to configure.
            uvicorn.run(
                "semestra.main:create_app",
                factory=True,
                host=args.host,
                port=args.port,
                proxy_headers=False,
            )
        case "desktop":
            from semestra.desktop import run

            sys.exit(run())
        case "backup":
            from pathlib import Path

            from semestra.core.backup import run_backup
            from semestra.core.config import get_settings

            dest = args.dest or get_settings().backup_dir
            if not dest:
                parser.error("pass a target directory or set SEMESTRA_BACKUP_DIR")
            for path in run_backup(get_settings(), Path(dest), include_storage=not args.db_only):
                sys.stdout.write(f"{path}\n")
        case "openapi":
            from contextlib import redirect_stdout

            # Libraries may print notices on import (PyMuPDF does); keep them out of the JSON.
            with redirect_stdout(sys.stderr):
                from semestra.main import create_app

                schema = create_app().openapi()
            json.dump(schema, sys.stdout, indent=2, ensure_ascii=False)
            sys.stdout.write("\n")
        case "capabilities":
            from contextlib import redirect_stdout

            with redirect_stdout(sys.stderr):
                from semestra.main import create_app
                from semestra.modules.agent.mcp_server import catalog

                create_app()  # registers every module's capabilities
                data = catalog()
            json.dump(data, sys.stdout, indent=2, ensure_ascii=False)
            sys.stdout.write("\n")
        case "events":
            from contextlib import redirect_stdout

            with redirect_stdout(sys.stderr):
                from semestra.core.events import events
                from semestra.main import create_app

                create_app()  # every module declares its events
            json.dump({"events": events.declared()}, sys.stdout, indent=2)
            sys.stdout.write("\n")
        case "ocr-models":
            import os

            from semestra.core.config import Settings
            from semestra.modules.ai import local_ocr

            # Not get_settings(): an image build has no secrets yet.
            default = str(Settings.model_fields["local_ocr_model"].default)
            model = args.model or os.environ.get("SEMESTRA_LOCAL_OCR_MODEL", default)
            for name in local_ocr.MODELS if args.all else (model,):
                local_ocr.download_blocking(name)
                sys.stdout.write(f"{name}: ready\n")
        case "embedding-models":
            from semestra.core.config import Settings
            from semestra.modules.ai import local_embedding

            # Not get_settings(): an image build has no secrets yet (only the paths matter).
            settings = Settings(env="dev")
            names = (
                local_embedding.PRESETS
                if args.all
                else (args.model or local_embedding.default_model(settings),)
            )
            for name in names:
                local_embedding.download_blocking(settings, name)
                sys.stdout.write(f"{name}: ready\n")
        case "local-engine":
            from pathlib import Path

            from semestra.modules.ai.engine import builds

            builds.install_for_image(Path(args.folder))
        case "check-sessions":
            from pathlib import Path

            from sqlalchemy.engine import make_url

            from semestra.core.config import get_settings
            from semestra.modules.agent import session_check

            db = Path(args.db or make_url(get_settings().database_url).database or "")
            if not db.is_file():  # the default path is relative to apps/api, like `semestra dev`
                parser.error(f"no database at {db}: run in apps/api or pass the file")
            try:
                report = session_check.check(db, since=args.since)
            except session_check.TooOld as e:
                parser.error(str(e))
            sys.stdout.write(session_check.render(report) + "\n")


if __name__ == "__main__":
    main()
