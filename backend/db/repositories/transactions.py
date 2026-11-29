"""Transactions and the spending/income aggregates computed in SQL.

Spending everywhere means: amount < 0 in base currency (COALESCE(amount_base,
amount)), transfer categories excluded. `until` is today's date: rows dated
in the future (scheduled payments) never count as spent."""
from __future__ import annotations

from datetime import date
from statistics import median

from dateutil.relativedelta import relativedelta

from backend.db.connection import Database

_INSERT = """INSERT OR IGNORE INTO transactions
             (account_id, date, value_date, description, reference,
              amount, amount_base, balance, notes, category)
             VALUES (:account_id, :date, :value_date, :description, :reference,
                     :amount, :amount_base, :balance, :notes, :category)"""
_OPTIONAL = ("value_date", "reference", "amount_base", "balance", "notes", "category")


def _placeholders(values) -> str:
    return ",".join("?" * len(values))


class TransactionRepository:
    def __init__(self, db: Database):
        self.db = db

    def rows(self, account_id: int | None = None, start: str | None = None, end: str | None = None,
             limit: int | None = None) -> list[dict]:
        """Newest first, with the account name."""
        conditions: list[str] = []
        params: list = []
        if account_id is not None:
            conditions.append("t.account_id = ?")
            params.append(account_id)
        if start:
            conditions.append("t.date >= ?")
            params.append(start)
        if end:
            conditions.append("t.date <= ?")
            params.append(end)
        where = ("WHERE " + " AND ".join(conditions)) if conditions else ""
        tail = f" LIMIT {int(limit)}" if limit is not None else ""
        with self.db.connect() as conn:
            return [dict(r) for r in conn.execute(
                f"""SELECT t.id, t.date, t.value_date, t.description, t.reference,
                           t.amount, t.amount_base, t.balance, t.notes, t.category,
                           a.name AS account, a.id AS account_id
                    FROM transactions t
                    JOIN accounts a ON a.id = t.account_id
                    {where}
                    ORDER BY t.date DESC, t.id DESC{tail}""", params)]

    def flows(self) -> list:
        """account_id, date, amount, amount_base, category, reference of every
        transaction, newest first — the lean rows return and savings maths need."""
        with self.db.connect() as conn:
            return conn.execute("SELECT account_id, date, amount, amount_base, category, reference "
                                "FROM transactions ORDER BY date DESC, id DESC").fetchall()

    def dashboard_figures(self, today: str, recent_from: str, month: str, excluded: set[str]) -> dict:
        """What the fallback dashboard insights read, computed in SQL: spending by
        category since `recent_from`, the uncategorised count, and this month's
        income and spending — all up to `today`, transfer categories excluded."""
        base = "COALESCE(amount_base, amount)"
        not_transfer = f"COALESCE(category, '') NOT IN ({_placeholders(excluded)})" if excluded else "1=1"
        names = sorted(excluded)
        with self.db.connect() as conn:
            recent = conn.execute(
                f"""SELECT COALESCE(category, 'Uncategorized') AS category, -SUM({base}) AS spend FROM transactions
                    WHERE date <= ? AND substr(date, 1, 10) >= ? AND {base} < 0 AND {not_transfer}
                    GROUP BY 1 ORDER BY 1""", [today, recent_from, *names]).fetchall()
            uncategorized = conn.execute(
                "SELECT COUNT(*) FROM transactions WHERE date <= ? AND (category IS NULL OR category IN ('', 'Other'))",
                (today,)).fetchone()[0]
            current = conn.execute(
                f"""SELECT SUM(CASE WHEN {base} > 0 THEN {base} ELSE 0 END), SUM(CASE WHEN {base} < 0 THEN -{base} ELSE 0 END)
                    FROM transactions WHERE date <= ? AND substr(date, 1, 7) = ? AND {not_transfer}""",
                [today, month, *names]).fetchone()
            any_rows = conn.execute("SELECT 1 FROM transactions WHERE date <= ? LIMIT 1", (today,)).fetchone()
        return {"any": any_rows is not None, "recent_spend": [(r["category"], r["spend"]) for r in recent],
                "uncategorized": uncategorized, "income": float(current[0] or 0), "spending": float(current[1] or 0)}

    def get(self, transaction_id: int) -> dict | None:
        with self.db.connect() as conn:
            row = conn.execute("SELECT id, date, description, amount, category FROM transactions WHERE id = ?",
                               (transaction_id,)).fetchone()
        return dict(row) if row else None

    def insert(self, rows: list[dict]) -> tuple[int, int]:
        """Idempotent import: rows already present (same account, date,
        description, amount) are skipped. Returns (inserted, skipped)."""
        params = [{"account_id": r["account_id"], "date": r["date"], "description": r["description"],
                   "amount": r["amount"], **{k: r.get(k) for k in _OPTIONAL}} for r in rows]
        with self.db.connect() as conn:
            before = conn.total_changes
            if params:
                conn.executemany(_INSERT, params)
            inserted = conn.total_changes - before
        return inserted, len(params) - inserted

    def update_category(self, transaction_id: int, category: str | None) -> None:
        with self.db.connect() as conn:
            conn.execute("UPDATE transactions SET category = ? WHERE id = ?", (category or None, transaction_id))

    def set_categories(self, updates: list[tuple[str, int]]) -> None:
        """[(category, id), ...] in one batch."""
        with self.db.connect() as conn:
            conn.executemany("UPDATE transactions SET category = ? WHERE id = ?", updates)

    def texts(self) -> list[dict]:
        """id, date, description, reference, amount, category — newest first (rule matching)."""
        with self.db.connect() as conn:
            return [dict(r) for r in conn.execute(
                "SELECT id, date, description, reference, amount, category FROM transactions ORDER BY date DESC, id DESC")]

    def monthly_spend_by_category(self, until: str, excluded: set[str], start_month: str | None = None,
                                  end_month: str | None = None,
                                  categories: list[str] | None = None) -> dict[str, dict[str, float]]:
        """{category: {'YYYY-MM': spent}} as positive floats; months without
        spending are absent. Uncategorised rows are left out."""
        conditions = ["COALESCE(amount_base, amount) < 0", "category IS NOT NULL", "date <= ?"]
        params: list = [until]
        if excluded:
            conditions.append(f"category NOT IN ({_placeholders(excluded)})")
            params += list(excluded)
        if categories is not None:
            if not categories:
                return {}
            conditions.append(f"category IN ({_placeholders(categories)})")
            params += categories
        if start_month:
            conditions.append("substr(date, 1, 7) >= ?")
            params.append(start_month)
        if end_month:
            conditions.append("substr(date, 1, 7) <= ?")
            params.append(end_month)
        with self.db.connect() as conn:
            rows = conn.execute(
                f"""SELECT category, substr(date, 1, 7) AS month, -SUM(COALESCE(amount_base, amount)) AS spent
                    FROM transactions WHERE {' AND '.join(conditions)} GROUP BY category, month""", params).fetchall()
        out: dict[str, dict[str, float]] = {}
        for r in rows:
            out.setdefault(r["category"], {})[r["month"]] = r["spent"]
        return out

    def monthly_total_spend(self, until: str, excluded: set[str], start_month: str | None = None,
                            end_month: str | None = None) -> dict[str, float]:
        """{'YYYY-MM': spent} across ALL spending — uncategorised rows count too,
        since a total cap must catch every negative non-transfer amount."""
        conditions = ["COALESCE(amount_base, amount) < 0", "date <= ?"]
        params: list = [until]
        if excluded:
            conditions.append(f"(category IS NULL OR category NOT IN ({_placeholders(excluded)}))")
            params += list(excluded)
        if start_month:
            conditions.append("substr(date, 1, 7) >= ?")
            params.append(start_month)
        if end_month:
            conditions.append("substr(date, 1, 7) <= ?")
            params.append(end_month)
        with self.db.connect() as conn:
            rows = conn.execute(
                f"""SELECT substr(date, 1, 7) AS month, -SUM(COALESCE(amount_base, amount)) AS spent
                    FROM transactions WHERE {' AND '.join(conditions)} GROUP BY month""", params).fetchall()
        return {r["month"]: r["spent"] for r in rows}

    def cash_flow_averages(self, today: date, months: int = 6) -> dict:
        """Income/spending averages over the last completed calendar months: base
        currency, uncategorised rows and zero-activity months included, transfers
        excluded. The current partial month never counts as a full one."""
        if months < 1:
            raise ValueError("months must be positive")
        end = today.replace(day=1)
        start = end - relativedelta(months=months)
        with self.db.connect() as conn:
            first = conn.execute("SELECT MIN(date) FROM transactions").fetchone()[0]
            if first:
                start = max(start, date.fromisoformat(first[:7] + "-01"))
            rows = conn.execute(
                """SELECT substr(t.date, 1, 7) AS month,
                          SUM(CASE WHEN COALESCE(t.amount_base,t.amount) > 0 THEN COALESCE(t.amount_base,t.amount) ELSE 0 END) AS income,
                          SUM(CASE WHEN COALESCE(t.amount_base,t.amount) < 0 THEN -COALESCE(t.amount_base,t.amount) ELSE 0 END) AS spending
                   FROM transactions t
                   LEFT JOIN categories c ON c.name = t.category
                   WHERE t.date >= ? AND t.date < ? AND COALESCE(c.is_transfer,0) = 0
                   GROUP BY month""", (start.isoformat(), end.isoformat())).fetchall()
        count = max(0, (end.year - start.year) * 12 + end.month - start.month)
        income = {r["month"]: r["income"] for r in rows}
        income_values = [income.get((start + relativedelta(months=i)).strftime("%Y-%m"), 0) for i in range(count)]
        return {
            "income": sum(income_values) / count if count else 0.0,
            "income_median": float(median(income_values)) if count else 0.0,
            "spending": sum(r["spending"] for r in rows) / count if count else 0.0,
            "months": count,
        }
