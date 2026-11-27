"""D1 behind the same small DB-API surface the repositories use on SQLite.

The repositories stay synchronous: every D1 promise is resolved with
`resolve` (pyodide.ffi.run_sync inside a Worker). Differences from SQLite
that callers must know:

- No multi-statement transactions. Each execute() commits on its own;
  executemany() and Database.batch() are one D1 batch(), which is atomic.
- connect_readonly() cannot open a read-only connection, so it refuses any
  statement that is not a single SELECT/WITH or that names a write keyword.
- Errors are re-raised as sqlite3.IntegrityError / sqlite3.OperationalError,
  so `except sqlite3.IntegrityError` in repositories keeps working.
"""
from __future__ import annotations

import re
import sqlite3
from collections.abc import Callable, Iterable, Iterator, Sequence
from typing import Any

from backend.db.connection import Database

# D1 statements per batch() call. Workers count every statement against the
# per-invocation query limit (1000 on the paid plan), so large imports must be
# split across requests anyway; this keeps one batch well inside it.
BATCH_SIZE = 500

_READS = re.compile(r"^\s*(select|with|pragma\s+(table_info|foreign_keys)|explain)\b", re.I)
_WRITE_WORDS = re.compile(
    r"\b(insert|update|delete|create|drop|alter|attach|detach|pragma|vacuum|reindex|analyze|savepoint|release|"
    r"begin|commit|rollback)\b|\breplace\b(?!\s*\()", re.I)


class Row(tuple):
    """sqlite3.Row look-alike: index, name and dict() access, in column order."""

    _columns: tuple[str, ...]

    def __new__(cls, columns: tuple[str, ...], values: Sequence[Any]) -> Row:
        row = super().__new__(cls, values)
        row._columns = columns
        return row

    def __getitem__(self, key):
        if isinstance(key, str):
            try:
                return tuple.__getitem__(self, self._columns.index(key))
            except ValueError:
                raise IndexError(f"No item with that key: {key}") from None
        return tuple.__getitem__(self, key)

    def keys(self) -> list[str]:
        return list(self._columns)


_CODE_SUFFIX = re.compile(r": SQLITE_[A-Z_]+( \(extended: SQLITE_[A-Z_]+\))?$")


def _error(exc: Exception) -> sqlite3.Error:
    """D1's "Error: D1_ERROR: <sqlite message>: SQLITE_<CODE>" as the sqlite3
    exception SQLite itself would raise, with the same message."""
    message = _CODE_SUFFIX.sub("", str(exc).strip().removeprefix("Error: ").removeprefix("D1_ERROR: "))
    if "SQLITE_CONSTRAINT" in str(exc) or "constraint failed" in message:
        return sqlite3.IntegrityError(message)
    return sqlite3.OperationalError(message)


_NAMED = re.compile(r"'(?:[^']|'')*'|\"(?:[^\"]|\"\")*\"|(?<![:\w]):([A-Za-z_]\w*)")


def positional(sql: str, params: Any) -> tuple[str, tuple]:
    """D1 binds only ? / ?NNN: turn :name placeholders (outside string
    literals) into ?N, with the dict's values in that order."""
    if not isinstance(params, dict):
        return sql, tuple(params)
    order: list[str] = []

    def number(match: re.Match) -> str:
        name = match.group(1)
        if name is None:
            return match.group(0)
        if name not in order:
            order.append(name)
        return f"?{order.index(name) + 1}"

    return _NAMED.sub(number, sql), tuple(params[name] for name in order)


MAX_PARAMS = 100   # D1's bound-parameter limit per statement
_INSERT_VALUES = re.compile(
    r"^(?P<head>\s*INSERT\s+(?:OR\s+\w+\s+)?INTO\s+[\w\"]+\s*\([^)]*\)\s*VALUES\s*)"
    r"(?P<row>\(\s*\?(?:\s*,\s*\?)*\s*\))(?P<tail>\s*(?:ON\s+CONFLICT\b.*)?)$", re.I | re.S)


def multi_row(sql: str, rows: list[tuple]) -> list[tuple[str, tuple]] | None:
    """`INSERT ... VALUES (?, ?)` × N rows as few multi-row INSERTs as D1's
    parameter limit allows (D1 counts statements, not rows, against the
    per-request query limit). SQLite applies OR IGNORE / ON CONFLICT row by row,
    so the result is the same as N single-row statements. None when the SQL is
    not a plain one-row INSERT."""
    match = _INSERT_VALUES.match(sql)
    if not match or not rows:
        return None
    width = match.group("row").count("?")
    per = max(1, MAX_PARAMS // width)
    out = []
    for start in range(0, len(rows), per):
        chunk = rows[start:start + per]
        values = ", ".join([match.group("row")] * len(chunk))
        out.append((match.group("head") + values + match.group("tail"), tuple(v for row in chunk for v in row)))
    return out


def _as_qmark(sql: str, rows: list) -> tuple[str, list[tuple]]:
    """Rows as tuples for `?` placeholders; dict rows have their :names
    replaced in order (each name used once, as in the repositories' INSERTs)."""
    if not rows or not isinstance(rows[0], dict):
        return sql, [tuple(r) for r in rows]
    names = [m.group(1) for m in _NAMED.finditer(sql) if m.group(1)]
    if len(set(names)) != len(names):
        return "", []
    qmark = _NAMED.sub(lambda m: "?" if m.group(1) else m.group(0), sql)
    return qmark, [tuple(r[name] for name in names) for r in rows]


def _is_read(sql: str) -> bool:
    return bool(_READS.match(sql))


class Cursor:
    def __init__(self, columns: tuple[str, ...] = (), rows: list[Row] | None = None,
                 rowcount: int = -1, lastrowid: int | None = None):
        self.description = tuple((name, None, None, None, None, None, None) for name in columns) or None
        self._rows = rows or []
        self._pos = 0
        self.rowcount = rowcount
        self.lastrowid = lastrowid

    def fetchone(self) -> Row | None:
        if self._pos >= len(self._rows):
            return None
        self._pos += 1
        return self._rows[self._pos - 1]

    def fetchmany(self, size: int = 1) -> list[Row]:
        out = self._rows[self._pos:self._pos + size]
        self._pos += len(out)
        return out

    def fetchall(self) -> list[Row]:
        out = self._rows[self._pos:]
        self._pos = len(self._rows)
        return out

    def __iter__(self) -> Iterator[Row]:
        return iter(self.fetchall())


class D1Connection:
    """What `with db.connect() as conn:` yields. Every statement autocommits."""

    def __init__(self, binding: Any, resolve: Callable[[Any], Any], *, readonly: bool = False,
                 raw_options: Any = None):
        self._db = binding
        self._resolve = resolve
        self.readonly = readonly
        self._raw_options = raw_options if raw_options is not None else {"columnNames": True}
        self.total_changes = 0

    def __enter__(self) -> D1Connection:
        return self

    def __exit__(self, *exc) -> None:
        return None

    def commit(self) -> None:
        return None

    def close(self) -> None:
        return None

    def _prepare(self, sql: str, params: Sequence[Any]):
        stmt = self._db.prepare(sql)
        return stmt.bind(*params) if params else stmt

    def _check_readonly(self, sql: str) -> None:
        if self.readonly and (not re.match(r"^\s*(select|with)\b", sql, re.I) or _WRITE_WORDS.search(sql)):
            raise sqlite3.OperationalError("attempt to write a readonly database")

    def execute(self, sql: str, params: Sequence[Any] | dict = ()) -> Cursor:
        self._check_readonly(sql)
        sql, params = positional(sql, params)
        try:
            if _is_read(sql):
                columns, *values = self._resolve(self._prepare(sql, params).raw(self._raw_options)) or [[]]
                names = tuple(columns)
                return Cursor(names, [Row(names, v) for v in values])
            meta = self._resolve(self._prepare(sql, params).run()).meta
        except sqlite3.Error:
            raise
        except Exception as exc:
            raise _error(exc) from None
        changes = int(meta.changes or 0)
        self.total_changes += changes
        return Cursor(rowcount=changes, lastrowid=meta.last_row_id)

    def executemany(self, sql: str, rows: Iterable[Sequence[Any] | dict]) -> Cursor:
        self._check_readonly(sql)
        rows = list(rows)
        packed = multi_row(*_as_qmark(sql, rows))
        statements = ([self._prepare(q, p) for q, p in packed] if packed is not None
                      else [self._prepare(*positional(sql, r)) for r in rows])
        changes = self.run_batch(statements)
        return Cursor(rowcount=changes)

    def run_batch(self, statements: list) -> int:
        changes = 0
        try:
            for start in range(0, len(statements), BATCH_SIZE):
                for result in self._resolve(self._db.batch(statements[start:start + BATCH_SIZE])):
                    changes += int(result.meta.changes or 0)
        except Exception as exc:
            raise _error(exc) from None
        self.total_changes += changes
        return changes

    def executescript(self, sql: str) -> None:
        """Schema changes go through `wrangler d1 migrations` (cloudflare/migrations/)."""
        raise sqlite3.OperationalError("executescript is not available on D1; apply migrations with wrangler")


class D1Database(Database):
    """The Database surface (connect / connect_readonly / batch) over a D1 binding."""

    applies_migrations = False

    def __init__(self, binding: Any, resolve: Callable[[Any], Any], raw_options: Any = None):
        super().__init__(":d1:")
        self.binding = binding
        self.resolve = resolve
        self.raw_options = raw_options if raw_options is not None else {"columnNames": True}

    def connect(self) -> D1Connection:  # type: ignore[override]
        return D1Connection(self.binding, self.resolve, raw_options=self.raw_options)

    def connect_readonly(self) -> D1Connection:  # type: ignore[override]
        return D1Connection(self.binding, self.resolve, readonly=True, raw_options=self.raw_options)

    def batch(self, statements: list[tuple[str, list]]) -> None:
        """Run [(sql, [params, ...]), ...] as one atomic D1 batch()."""
        conn = self.connect()
        prepared = [conn._prepare(*positional(sql, p)) for sql, rows in statements for p in rows]
        if len(prepared) > BATCH_SIZE:
            raise sqlite3.OperationalError(f"batch of {len(prepared)} statements exceeds {BATCH_SIZE}")
        conn.run_batch(prepared)
