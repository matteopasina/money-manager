"""The one place that opens SQLite connections (a D1 binding later)."""
from __future__ import annotations

import sqlite3


class Database:
    def __init__(self, path: str):
        self.path = path

    def connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.path)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        return conn

    def connect_readonly(self) -> sqlite3.Connection:
        """Read-only connection for LLM-written SQL (run_sql)."""
        conn = sqlite3.connect(f"file:{self.path}?mode=ro", uri=True)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA query_only = ON")
        return conn
