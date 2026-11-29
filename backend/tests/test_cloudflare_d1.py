"""D1 adapter details the golden suite does not reach (make test-d1 runs the rest)."""
import sqlite3

import pytest
from fake_d1 import FakeD1

from backend.cloudflare.d1 import D1Database, positional


@pytest.fixture
def d1(tmp_path):
    db = D1Database(FakeD1(str(tmp_path / "d1.db")), lambda value: value)
    with db.connect() as conn:
        conn.execute("CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT UNIQUE, note TEXT)")
    return db


def test_named_parameters_become_positional_outside_string_literals():
    sql, params = positional("SELECT ':skip', a FROM t WHERE a = :a AND b = :b OR c = :a AND d = '12:00'", {"b": 2, "a": 1})
    assert sql == "SELECT ':skip', a FROM t WHERE a = ?1 AND b = ?2 OR c = ?1 AND d = '12:00'"
    assert params == (1, 2)
    assert positional("SELECT ?", [5]) == ("SELECT ?", (5,))


def test_rows_behave_like_sqlite_rows(d1):
    with d1.connect() as conn:
        cur = conn.execute("INSERT INTO t (name, note) VALUES (?, ?)", ("a", None))
        assert (cur.rowcount, cur.lastrowid) == (1, 1)
        row = conn.execute("SELECT id, name, note, name AS name FROM t").fetchone()
    assert (row[0], row["name"], row["note"]) == (1, "a", None)
    assert row.keys() == ["id", "name", "note", "name"]
    assert dict(zip(row.keys(), row, strict=True))["id"] == 1
    with pytest.raises(IndexError):
        row["missing"]


def test_errors_are_sqlite3_exceptions_with_sqlite_messages(d1):
    with d1.connect() as conn:
        conn.execute("INSERT INTO t (name) VALUES ('a')")
        with pytest.raises(sqlite3.IntegrityError, match="UNIQUE constraint failed: t.name$"):
            conn.execute("INSERT INTO t (name) VALUES ('a')")
        with pytest.raises(sqlite3.OperationalError, match="^no such table: nope$"):
            conn.execute("SELECT * FROM nope")


def test_executemany_is_one_atomic_batch(d1):
    with d1.connect() as conn:
        with pytest.raises(sqlite3.IntegrityError):
            conn.executemany("INSERT INTO t (name) VALUES (?)", [("x",), ("y",), ("x",)])
        assert conn.execute("SELECT COUNT(*) FROM t").fetchone()[0] == 0
        assert conn.executemany("INSERT OR IGNORE INTO t (name) VALUES (?)", [("x",), ("x",), ("y",)]).rowcount == 2
        assert conn.total_changes == 2


@pytest.mark.parametrize("sql", [
    "DELETE FROM t",
    "WITH x AS (SELECT 1) DELETE FROM t",
    "SELECT 1; DROP TABLE t",
    "WITH x AS (SELECT 1) INSERT INTO t (name) SELECT 'z'",
    "PRAGMA writable_schema = ON",
    "  update t set name = 'q'",
])
def test_readonly_connection_refuses_writes(d1, sql):
    conn = d1.connect_readonly()
    with pytest.raises(sqlite3.OperationalError, match="readonly"):
        conn.execute(sql)
    assert conn.execute("SELECT replace('ab', 'a', 'c') AS v").fetchone()["v"] == "cb"


def test_committed_d1_migration_matches_the_schema():
    import importlib.util
    from pathlib import Path
    root = Path(__file__).resolve().parents[2]
    spec = importlib.util.spec_from_file_location("build_worker", root / "scripts" / "build_worker.py")
    build = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(build)
    assert (root / "cloudflare" / "migrations" / "0001_init.sql").read_text() == build.migration_sql(), \
        "run make worker-build after changing backend/db/schema.py"


def test_export_round_trips_a_database_into_d1(demo_template, tmp_path):
    """scripts/export_d1.py output, applied after the migration, rebuilds every row."""
    import importlib.util
    from pathlib import Path
    root = Path(__file__).resolve().parents[2]
    spec = importlib.util.spec_from_file_location("export_d1", root / "scripts" / "export_d1.py")
    export = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(export)
    target = sqlite3.connect(tmp_path / "d1.db")
    target.executescript((root / "cloudflare" / "migrations" / "0001_init.sql").read_text())
    target.executescript("\n".join(export.dump(demo_template)))
    source = sqlite3.connect(demo_template)
    for table in export.tables(source):
        query = f'SELECT * FROM "{table}" ORDER BY 1'
        assert target.execute(query).fetchall() == source.execute(query).fetchall(), table


def test_bulk_inserts_are_packed_into_multi_row_statements(tmp_path):
    from backend.cloudflare.d1 import multi_row
    d1 = FakeD1(str(tmp_path / "pack.db"))
    db = D1Database(d1, lambda value: value)
    with db.connect() as conn:
        conn.execute("CREATE TABLE p (k TEXT PRIMARY KEY, a INT, b INT, c INT, d INT)")
        before = d1.statements
        rows = [(f"k{i % 120}", i, i, i, i) for i in range(150)]          # 30 duplicates, ignored
        assert conn.executemany("INSERT OR IGNORE INTO p (k, a, b, c, d) VALUES (?, ?, ?, ?, ?)", rows).rowcount == 120
        assert d1.statements - before == 8                                  # 20 rows (100 params) per statement
        upsert = "INSERT INTO p (k, a, b, c, d) VALUES (?, ?, ?, ?, ?) ON CONFLICT(k) DO UPDATE SET a = excluded.a"
        conn.executemany(upsert, [("k1", -1, 0, 0, 0), ("k1", -2, 0, 0, 0)])
        assert conn.execute("SELECT a FROM p WHERE k = 'k1'").fetchone()[0] == -2   # last row wins, as row by row
        named = [{"k": f"n{i}", "a": i, "b": 0, "c": 0, "d": 0} for i in range(40)]
        before = d1.statements
        conn.executemany("INSERT OR IGNORE INTO p (k, a, b, c, d) VALUES (:k, :a, :b, :c, :d)", named)
        assert d1.statements - before == 2
        assert conn.execute("SELECT a FROM p WHERE k = 'n39'").fetchone()[0] == 39
    assert multi_row("UPDATE p SET a = ? WHERE k = ?", [(1, "x")]) is None
    assert multi_row("INSERT INTO p (k) SELECT ?", [("x",)]) is None


def test_export_loads_parents_first_and_skips_legacy_tables(demo_template, tmp_path):
    """A local upgrade that rebuilt `accounts` moves it after its children in
    sqlite_master; the dump must still load with foreign keys checked per row."""
    import importlib.util
    import shutil
    from pathlib import Path
    root = Path(__file__).resolve().parents[2]
    spec = importlib.util.spec_from_file_location("export_d1", root / "scripts" / "export_d1.py")
    export = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(export)
    source = tmp_path / "legacy.db"
    shutil.copy(demo_template, source)
    conn = sqlite3.connect(source)
    sql = conn.execute("SELECT sql FROM sqlite_master WHERE name = 'accounts'").fetchone()[0]
    conn.executescript(f"""PRAGMA foreign_keys = OFF;
        ALTER TABLE accounts RENAME TO accounts_old; {sql};
        INSERT INTO accounts SELECT * FROM accounts_old; DROP TABLE accounts_old;
        CREATE TABLE snapshots (x); INSERT INTO snapshots VALUES (1);""")
    conn.close()
    target = sqlite3.connect(tmp_path / "d1.db", isolation_level=None)
    target.executescript((root / "cloudflare" / "migrations" / "0001_init.sql").read_text())
    target.execute("PRAGMA foreign_keys = ON")
    for line in export.dump(str(source))[1:]:
        target.execute(line)
    assert "snapshots" not in {r[0] for r in target.execute("SELECT name FROM sqlite_master")}
    assert target.execute("SELECT COUNT(*) FROM transactions").fetchone()[0] > 0
