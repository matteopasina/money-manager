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


def _b64(data: bytes) -> str:
    import base64
    return base64.b64encode(data).decode()


def _geodata() -> dict:
    """The public offline datasets (Natural Earth, GeoNames), for the Worker's ResourceLoader."""
    folder = ROOT / "backend" / "geodata"
    return {name: _b64((folder / name).read_bytes()) for name in ("cities15000.tsv.gz", "countries.geojson")}


def _import_files() -> dict:
    """The invented sample files of test_golden_importers, byte for byte."""
    sys.path.insert(0, str(ROOT / "backend" / "tests"))
    import test_golden_importers as t
    files = {name: {"filename": t._content(name)[0], "data": _b64(t._content(name)[1])} for name in t.FILES}
    files["_bbva_without_header"] = {"filename": "bbva.xlsx", "data": _b64(t._xlsx([["nothing"], ["here"]]))}
    files["_flex_statement"] = {"filename": "flex.xml", "data": _b64(t.FLEX_STATEMENT.encode())}
    files["_flex_positions_only"] = {"filename": "nav.xml", "data": _b64(t.FLEX_POSITIONS_ONLY.encode())}
    return files


def _demo_gets() -> dict:
    """test_golden_api_read.DEMO_GETS: every read endpoint the goldens pin."""
    import test_golden_api_read as t
    return t.DEMO_GETS


def _fernet_vector() -> dict:
    """A token made by Python's cryptography with a throwaway key: the TS Fernet
    store must read it and produce the same bytes."""
    import base64

    from cryptography.fernet import Fernet
    key = base64.urlsafe_b64encode(b"0123456789abcdef0123456789abcdef")
    token = Fernet(key)._encrypt_from_parts(b"test-value", 1794700000, b"0123456789abcdef").decode()
    return {"key": key.decode(), "token": "enc:" + token}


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
    OUT.write_text(json.dumps({"frozen_now": FROZEN_NOW, "statements": statements, "geodata": _geodata(),
                               "imports": _import_files(), "demo_gets": _demo_gets(),
                               "fernet_vector": _fernet_vector()}))
    print(f"{len(statements)} statements → {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
