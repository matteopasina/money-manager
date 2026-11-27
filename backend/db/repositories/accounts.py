from __future__ import annotations

import sqlite3

from backend.db.connection import Database
from backend.domain import Account
from backend.errors import Conflict


def _account(r) -> Account:
    return Account(id=r["id"], name=r["name"], currency=r["currency"],
                   account_type=r["account_type"], active=bool(r["active"]))


class AccountRepository:
    def __init__(self, db: Database):
        self.db = db

    def list(self, active_only: bool = False) -> list[Account]:
        where = " WHERE active = 1" if active_only else ""
        with self.db.connect() as conn:
            rows = conn.execute(f"SELECT * FROM accounts{where} ORDER BY account_type, name").fetchall()
        return [_account(r) for r in rows]

    def get(self, account_id: int) -> Account | None:
        with self.db.connect() as conn:
            row = conn.execute("SELECT * FROM accounts WHERE id = ?", (account_id,)).fetchone()
        return _account(row) if row else None

    def add(self, name: str, currency: str, account_type: str) -> Account:
        try:
            with self.db.connect() as conn:
                cur = conn.execute("INSERT INTO accounts (name, currency, account_type) VALUES (?, ?, ?)",
                                   (name, currency.upper(), account_type))
        except sqlite3.IntegrityError as exc:
            if "accounts.name" in str(exc):
                raise Conflict("Account name already exists") from exc
            raise
        return Account(id=cur.lastrowid, name=name, currency=currency.upper(), account_type=account_type)

    def update(self, account_id: int, name: str, currency: str, account_type: str, active: bool) -> None:
        with self.db.connect() as conn:
            conn.execute("UPDATE accounts SET name = ?, currency = ?, account_type = ?, active = ? WHERE id = ?",
                         (name, currency.upper(), account_type, int(active), account_id))
