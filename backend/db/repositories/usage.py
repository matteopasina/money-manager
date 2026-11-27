"""ui_events: local usage monitoring. Hidden from run_sql/get_schema."""
from __future__ import annotations

from backend.db.connection import Database

_INSERT = ("INSERT INTO ui_events (ts, session, kind, page, target, ref, duration_ms, vw, vh, theme, status) "
           "VALUES (?,?,?,?,?,?,?,?,?,?,?)")
_PURGE = "DELETE FROM ui_events WHERE ts < ?"


class UsageRepository:
    def __init__(self, db: Database):
        self.db = db

    def add(self, rows: list[tuple], purge_before: str) -> None:
        """Store events and drop those older than `purge_before`, atomically."""
        self.db.batch([(_INSERT, rows), (_PURGE, [(purge_before,)])])

    def purge(self, before: str) -> int:
        with self.db.connect() as conn:
            return conn.execute(_PURGE, (before,)).rowcount

    def clear(self) -> int:
        with self.db.connect() as conn:
            return conn.execute("DELETE FROM ui_events").rowcount

    def since(self, ts: str) -> list:
        with self.db.connect() as conn:
            return conn.execute("SELECT ts, session, kind, page, target, ref, duration_ms, vw, theme, status "
                                "FROM ui_events WHERE ts >= ? ORDER BY id", (ts,)).fetchall()
