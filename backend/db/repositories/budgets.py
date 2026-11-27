from __future__ import annotations

import sqlite3

from backend.db.connection import Database
from backend.domain import Budget
from backend.errors import Conflict


class BudgetRepository:
    def __init__(self, db: Database):
        self.db = db

    def list(self) -> list[Budget]:
        with self.db.connect() as conn:
            return [Budget(id=r["id"], category_name=r["category_name"], monthly_amount=r["monthly_amount"],
                           rollover=bool(r["rollover"]), start_month=r["start_month"], active=bool(r["active"]))
                    for r in conn.execute("SELECT * FROM budgets ORDER BY category_name")]

    def upsert(self, b: Budget) -> Budget:
        """start_month is never updated — it anchors rollover accrual.
        A second budget for a category raises Conflict."""
        try:
            return self._upsert(b)
        except sqlite3.IntegrityError as exc:
            raise Conflict(f"A budget for '{b.category_name}' already exists") from exc

    def _upsert(self, b: Budget) -> Budget:
        with self.db.connect() as conn:
            if b.id:
                conn.execute("UPDATE budgets SET category_name=?, monthly_amount=?, rollover=?, active=? WHERE id=?",
                             (b.category_name, b.monthly_amount, int(b.rollover), int(b.active), b.id))
                return b
            cur = conn.execute(
                "INSERT INTO budgets (category_name, monthly_amount, rollover, start_month, active) VALUES (?, ?, ?, ?, ?)",
                (b.category_name, b.monthly_amount, int(b.rollover), b.start_month, int(b.active)))
        return Budget(id=cur.lastrowid, category_name=b.category_name, monthly_amount=b.monthly_amount,
                      rollover=b.rollover, start_month=b.start_month, active=b.active)

    def delete(self, budget_id: int) -> None:
        with self.db.connect() as conn:
            conn.execute("DELETE FROM budgets WHERE id = ?", (budget_id,))
