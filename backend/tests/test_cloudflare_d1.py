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
