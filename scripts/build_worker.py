"""Prepare cloudflare/ for wrangler: copy backend/ into cloudflare/src/backend
(without tests, the local-only MCP server, caches or the frontend build) and
write the D1 migration from the schema.

    .venv/bin/python scripts/build_worker.py      # or: make worker-build
"""
from __future__ import annotations

import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from backend.db.schema import SCHEMA  # noqa: E402

TARGET = ROOT / "cloudflare" / "src" / "backend"
MIGRATION = ROOT / "cloudflare" / "migrations" / "0001_init.sql"
EXCLUDE = shutil.ignore_patterns("tests", "static", "__pycache__", "*.pyc", "mcp_server.py", ".DS_Store")


def migration_sql() -> str:
    return ("-- Generated from backend/db/schema.py by scripts/build_worker.py; do not edit.\n"
            "-- Later schema changes: append (version, sql) to db/migrations.MIGRATIONS and add 0002_*.sql.\n"
            + SCHEMA.strip() + "\n")


def main() -> None:
    if TARGET.exists():
        shutil.rmtree(TARGET)
    shutil.copytree(ROOT / "backend", TARGET, ignore=EXCLUDE)
    MIGRATION.write_text(migration_sql())
    config = ROOT / "cloudflare" / "wrangler.toml"
    if not config.exists():
        shutil.copy(ROOT / "cloudflare" / "wrangler.example.toml", config)
        print("created cloudflare/wrangler.toml from the example: put your D1 database_id in it")
    files = sum(1 for _ in TARGET.rglob("*") if _.is_file())
    print(f"copied backend/ → {TARGET.relative_to(ROOT)} ({files} files); wrote {MIGRATION.relative_to(ROOT)}")
    if not (ROOT / "backend" / "static" / "dist" / "index.html").exists():
        print("note: no frontend build yet (cd frontend && npm run build)")


if __name__ == "__main__":
    main()
