"""Dump a local SQLite database's rows as SQL that `wrangler d1 execute` accepts
(no BEGIN/COMMIT, no schema: D1 gets that from cloudflare/migrations/).

    .venv/bin/python scripts/export_d1.py SOURCE.db OUT.sql
    cd cloudflare && npx wrangler d1 execute fuoco --local --file ../OUT.sql   # or --remote

Secret settings stay encrypted with the source DB's key: set that key as the
Worker's FERNET_KEY secret (the content of SOURCE.db.key). OUT.sql holds all
the data of SOURCE, including location history: keep it out of git and delete
it after the import.
"""
from __future__ import annotations

import re
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _literal(value) -> str:
    if value is None:
        return "NULL"
    if isinstance(value, bool):
        return str(int(value))
    if isinstance(value, (int, float)):
        return repr(value)
    if isinstance(value, bytes):
        return f"X'{value.hex()}'"
    return "'" + str(value).replace("'", "''") + "'"


def schema_tables() -> list[str]:
    """The tables D1 has, in migration order (parents before children): legacy
    local tables are not copied, and rows load in an order D1 accepts even if a
    local upgrade rebuilt a parent table (which moves it in sqlite_master)."""
    sql = "\n".join(p.read_text() for p in sorted((ROOT / "cloudflare" / "migrations").glob("*.sql")))
    return re.findall(r"CREATE TABLE IF NOT EXISTS (\w+)", sql)


def tables(conn: sqlite3.Connection) -> list[str]:
    """User tables in creation order (parents before the tables that reference them)."""
    return [r[0] for r in conn.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' "
        "AND name <> '_cf_KV' AND name <> 'd1_migrations' ORDER BY rowid")]


def dump(source: str) -> list[str]:
    conn = sqlite3.connect(f"file:{source}?mode=ro", uri=True)
    lines = ["PRAGMA defer_foreign_keys = true;"]
    wanted = schema_tables()
    present = tables(conn)
    for table in present:
        if table not in wanted:
            skipped = conn.execute(f'SELECT COUNT(*) FROM "{table}"').fetchone()[0]
            print(f"skipped legacy table {table} ({skipped} rows): not in the D1 schema", file=sys.stderr)
    for table in (t for t in wanted if t in present):
        cur = conn.execute(f'SELECT * FROM "{table}"')
        columns = ", ".join(f'"{d[0]}"' for d in cur.description)
        for row in cur:
            lines.append(f'INSERT OR REPLACE INTO "{table}" ({columns}) VALUES ({", ".join(map(_literal, row))});')
    conn.close()
    return lines


def main() -> None:
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    source, out = sys.argv[1], Path(sys.argv[2])
    if out.resolve().is_relative_to(ROOT) and not out.name.endswith(".sql"):
        sys.exit("OUT must be a .sql file")
    lines = dump(source)
    out.write_text("\n".join(lines) + "\n")
    print(f"{len(lines) - 1} rows → {out}")


if __name__ == "__main__":
    main()
