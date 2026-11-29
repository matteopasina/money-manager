"""A stand-in for a Workers D1 binding, backed by a local SQLite file.

It returns what the Python Workers runtime returns (checked in wrangler dev on
2026-11-28): raw({columnNames}) gives [[names], [values], ...] as Python lists,
run() gives an object with .meta.changes / .meta.last_row_id, batch() takes a
Python list and is atomic, and errors are plain exceptions whose message reads
"Error: D1_ERROR: <sqlite message>: SQLITE_<CODE>". Every statement autocommits.
"""
from __future__ import annotations

import sqlite3
from types import SimpleNamespace


class FakeD1:
    def __init__(self, path: str):
        self.conn = sqlite3.connect(path, isolation_level=None, check_same_thread=False)
        self.conn.execute("PRAGMA foreign_keys = ON")
        self.statements = 0

    def prepare(self, sql: str) -> FakeStatement:
        return FakeStatement(self, sql, ())

    def batch(self, statements: list[FakeStatement]) -> list:
        self.conn.execute("BEGIN")
        try:
            results = [s.run() for s in statements]
        except Exception:
            self.conn.execute("ROLLBACK")
            raise
        self.conn.execute("COMMIT")
        return results

    def _execute(self, sql: str, params: tuple):
        self.statements += 1
        try:
            return self.conn.execute(sql, params)
        except sqlite3.IntegrityError as exc:
            raise RuntimeError(f"Error: D1_ERROR: {exc}: SQLITE_CONSTRAINT") from None
        except sqlite3.Error as exc:
            raise RuntimeError(f"Error: D1_ERROR: {exc}: SQLITE_ERROR") from None


class FakeStatement:
    def __init__(self, d1: FakeD1, sql: str, params: tuple):
        self.d1, self.sql, self.params = d1, sql, params

    def bind(self, *params) -> FakeStatement:
        for p in params:
            if not (p is None or isinstance(p, (str, int, float, bytes))):
                raise RuntimeError(f"Error: D1_TYPE_ERROR: Type '{type(p).__name__}' not supported")
        return FakeStatement(self.d1, self.sql, params)

    def raw(self, options=None) -> list:
        cur = self.d1._execute(self.sql, self.params)
        rows = [list(r) for r in cur.fetchall()]
        if options and options.get("columnNames"):
            return [[d[0] for d in cur.description or ()], *rows]
        return rows

    def run(self):
        before = self.d1.conn.total_changes
        cur = self.d1._execute(self.sql, self.params)
        cur.fetchall()
        return SimpleNamespace(meta=SimpleNamespace(changes=self.d1.conn.total_changes - before,
                                                    last_row_id=cur.lastrowid))
