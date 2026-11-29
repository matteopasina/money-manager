"""Build the golden-test demo DB (synthetic, "today" frozen like the pytest
fixture) and write its rows as JSON SQL statements for the TypeScript Worker
tests (worker-ts/test/fixtures/demo.json, gitignored).

    .venv/bin/python scripts/export_ts_fixture.py
"""
from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import random
import sys
import tempfile
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "scripts"))

FROZEN_NOW = "2026-11-15 12:00:00"   # must match backend/tests/conftest.py
OUT = ROOT / "worker-ts" / "test" / "fixtures" / "demo.json"


def _module(name: str):
    spec = importlib.util.spec_from_file_location(name, ROOT / "scripts" / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _sequences(path: str) -> list[str]:
    """AUTOINCREMENT counters, so new rows get the ids the Python goldens saw."""
    import sqlite3
    conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    rows = conn.execute("SELECT name, seq FROM sqlite_sequence ORDER BY name").fetchall()
    conn.close()
    out = ["DELETE FROM sqlite_sequence"]   # the inserts above already wrote rows here
    return out + [f"INSERT INTO sqlite_sequence (name, seq) VALUES ('{name}', {int(seq)})" for name, seq in rows]


def main() -> None:
    import litellm  # noqa: F401  (imported before freezing time, like conftest._preload)
    from freezegun import freeze_time

    seeder = _module("seed_demo_db")
    seeder.TODAY = date.fromisoformat(FROZEN_NOW[:10])
    seeder.rng = random.Random(42)
    export = _module("export_d1")
    with tempfile.TemporaryDirectory() as tmp:
        path = str(Path(tmp) / "demo.db")
        with freeze_time(FROZEN_NOW), contextlib.redirect_stdout(io.StringIO()):
            seeder.build(path)
        statements = [s.rstrip(";") for s in export.dump(path)]
        statements += _sequences(path)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({"frozen_now": FROZEN_NOW, "statements": statements}))
    print(f"{len(statements)} statements → {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
