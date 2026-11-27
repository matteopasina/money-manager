from __future__ import annotations

from backend.db.connection import Database

_UPSERT = """INSERT INTO balances (account_id, date, amount_native, amount_base)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(account_id, date) DO UPDATE
                 SET amount_native = excluded.amount_native,
                     amount_base   = excluded.amount_base"""


class BalanceRepository:
    def __init__(self, db: Database):
        self.db = db

    def rows(self) -> list[dict]:
        """Every snapshot with its account, oldest first."""
        with self.db.connect() as conn:
            return [dict(r) for r in conn.execute(
                """SELECT b.id, b.date, b.amount_native, b.amount_base,
                          a.id AS account_id, a.name AS account, a.currency, a.account_type
                   FROM balances b
                   JOIN accounts a ON a.id = b.account_id
                   ORDER BY b.date""")]

    def upsert(self, rows: list[tuple[int, str, float, float]]) -> int:
        """rows: [(account_id, date, amount_native, amount_base), ...] — one
        snapshot per account and day; a second write for the day replaces it."""
        with self.db.connect() as conn:
            return conn.executemany(_UPSERT, rows).rowcount if rows else 0

    @staticmethod
    def upsert_statement(rows: list[tuple[int, str, float, float]]) -> tuple[str, list]:
        """The upsert as a batch statement, to write it atomically with others."""
        return _UPSERT, rows

    def update(self, balance_id: int, amount_native: float, amount_base: float) -> None:
        with self.db.connect() as conn:
            conn.execute("UPDATE balances SET amount_native = ?, amount_base = ? WHERE id = ?",
                         (amount_native, amount_base, balance_id))

    def delete(self, balance_id: int) -> None:
        with self.db.connect() as conn:
            conn.execute("DELETE FROM balances WHERE id = ?", (balance_id,))
