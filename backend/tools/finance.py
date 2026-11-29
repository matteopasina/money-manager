"""Read-only finance tools for the chat and MCP (amounts in base currency)."""
from __future__ import annotations

import re
import sqlite3
from datetime import date
from typing import TYPE_CHECKING, Any

from dateutil.relativedelta import relativedelta

from backend.services.analytics import latest_per_account

if TYPE_CHECKING:
    from backend.container import Container

# app_settings holds credentials; movement tables hold location history, which
# must not reach the LLM provider raw (the movement tools expose aggregates);
# ui_events is the private local usage log (Impostazioni → Utilizzo).
SQL_BLOCKED_TABLES = {"app_settings", "movement_segments", "movement_visits", "movement_days", "movement_places",
                      "movement_homes", "ui_events"}
SQL_MAX_ROWS = 200


def _balances_until_today(c: Container) -> list[dict]:
    today = c.clock.local_now().strftime("%Y-%m-%d")
    return [r for r in c.balances.rows() if r["date"] <= today]


def _range(c: Container, months: int) -> tuple[str, str]:
    end = c.clock.local_now()
    return (end - relativedelta(months=months)).strftime("%Y-%m-%d"), end.strftime("%Y-%m-%d")


def _total(rows) -> float:
    return float(sum(r["amount_base"] for r in rows))


def get_net_worth_summary(c: Container, inputs: dict[str, Any]) -> dict:
    rows = _balances_until_today(c)
    if not rows:
        return {"error": "No balance data"}
    latest = latest_per_account(rows).values()
    by_type: dict[str, float] = {}
    for r in sorted(latest, key=lambda r: r["account_type"]):
        by_type[r["account_type"]] = by_type.get(r["account_type"], 0.0) + r["amount_base"]
    total = _total(latest)
    newest = max(r["date"][:10] for r in rows)

    def net_worth_at(delta: relativedelta) -> float | None:
        target = (date.fromisoformat(newest) - delta).isoformat()
        earlier = [r for r in rows if r["date"][:10] <= target]
        return _total(latest_per_account(earlier).values()) if earlier else None

    nw_1m, nw_1y = net_worth_at(relativedelta(months=1)), net_worth_at(relativedelta(years=1))
    return {"total": round(total, 2), "currency": c.app_settings.base_currency(),
            "by_type": {k: round(float(v), 2) for k, v in by_type.items()},
            "change_1_month": round(total - nw_1m, 2) if nw_1m is not None else None,
            "change_1_year": round(total - nw_1y, 2) if nw_1y is not None else None}


def get_account_balances(c: Container, inputs: dict[str, Any]) -> dict:
    rows = _balances_until_today(c)
    if not rows:
        return {"accounts": []}
    latest = sorted(latest_per_account(rows).values(), key=lambda r: r["amount_base"], reverse=True)
    return {"accounts": [{"account": r["account"], "type": r["account_type"], "currency": r["currency"],
                          "amount_base": round(float(r["amount_base"]), 2), "as_of": r["date"][:10]} for r in latest],
            "currency": c.app_settings.base_currency()}


_BASE = "COALESCE(t.amount_base, t.amount)"


def _non_transfer(c: Container) -> tuple[str, list]:
    names = sorted(c.categories.transfer_names())
    if not names:
        return "1=1", []
    return f"(t.category IS NULL OR t.category NOT IN ({','.join('?' * len(names))}))", names


def get_spending_by_category(c: Container, inputs: dict[str, Any]) -> dict:
    months = int((inputs or {}).get("months", 3))
    start, end = _range(c, months)
    where, params = _non_transfer(c)
    with c.database.connect() as conn:
        rows = conn.execute(
            f"""SELECT COALESCE(NULLIF(t.category, ''), 'Uncategorized') AS category, -SUM({_BASE}) AS spent
                FROM transactions t WHERE t.date >= ? AND t.date <= ? AND {_BASE} < 0 AND {where}
                GROUP BY 1 ORDER BY 1""", [start, end, *params]).fetchall()
    if not rows:
        return {"categories": [], "total": 0, "period_months": months}
    total = float(sum(r["spent"] for r in rows))
    ranked = sorted(rows, key=lambda r: r["spent"], reverse=True)
    return {"categories": [{"category": r["category"], "total": round(float(r["spent"]), 2),
                            "pct": round(float(r["spent"]) / total * 100, 1)} for r in ranked],
            "total": round(total, 2), "period_months": months, "currency": c.app_settings.base_currency()}


def get_monthly_cash_flow(c: Container, inputs: dict[str, Any]) -> dict:
    months = int((inputs or {}).get("months", 6))
    start, end = _range(c, months)
    where, params = _non_transfer(c)
    with c.database.connect() as conn:
        rows = conn.execute(
            f"""SELECT substr(t.date, 1, 7) AS month,
                       SUM(CASE WHEN {_BASE} > 0 THEN {_BASE} END) AS income,
                       -SUM(CASE WHEN {_BASE} < 0 THEN {_BASE} END) AS expenses
                FROM transactions t WHERE t.date >= ? AND t.date <= ? AND {where}
                GROUP BY 1 HAVING income IS NOT NULL OR expenses IS NOT NULL ORDER BY 1""",
            [start, end, *params]).fetchall()
        any_rows = conn.execute("SELECT 1 FROM transactions t WHERE t.date >= ? AND t.date <= ? LIMIT 1",
                                (start, end)).fetchone()
    if not any_rows:
        return {"months": []}
    out = []
    for r in rows:
        income, expenses = float(r["income"] or 0), float(r["expenses"] or 0)
        out.append({"month": r["month"], "income": round(income, 2), "expenses": round(expenses, 2),
                    "net": round(income - expenses, 2)})
    return {"months": out, "currency": c.app_settings.base_currency()}


def get_recent_transactions(c: Container, inputs: dict[str, Any]) -> dict:
    inputs = inputs or {}
    limit = int(inputs.get("limit", 20))
    category, account = inputs.get("category"), inputs.get("account")
    # Without filters only `limit` rows are read; with them, case-insensitive
    # Unicode matching happens here (SQLite's lower() is ASCII-only).
    rows = c.transactions.rows(limit=limit if limit >= 0 and not category and not account else None)
    if category:
        rows = [r for r in rows if r["category"] is not None and r["category"].lower() == category.lower()]
    if account:   # a regular expression, as pandas' str.contains treated it
        rows = [r for r in rows if re.search(account.lower(), (r["account"] or "").lower())]
    return {"transactions": [
        {"date": r["date"], "description": r["description"], "amount": round(float(r["amount"]), 2),
         "amount_base": round(float(r["amount"] if r["amount_base"] is None else r["amount_base"]), 2),
         "category": r["category"], "account": r["account"]}
        for r in rows[:limit]]}


def get_net_worth_trend(c: Container, inputs: dict[str, Any]) -> dict:
    months = int((inputs or {}).get("months", 12))
    rows = _balances_until_today(c)
    if not rows:
        return {"trend": []}
    # Each account's latest balance per month, carried through other accounts'
    # update months — including observations before the requested lookback.
    last_in_month: dict[tuple[str, int], float] = {}
    for r in sorted(rows, key=lambda r: r["date"]):
        last_in_month[(r["date"][:7], r["account_id"])] = r["amount_base"]
    current: dict[int, float] = {}
    cutoff = (c.clock.local_now() - relativedelta(months=months)).strftime("%Y-%m")
    trend = []
    for month in sorted({m for m, _ in last_in_month}):
        current.update({a: v for (m, a), v in last_in_month.items() if m == month})
        if month >= cutoff:
            trend.append({"month": month, "net_worth": round(float(sum(current[a] for a in sorted(current))), 2)})
    return {"trend": trend, "currency": c.app_settings.base_currency()}


def get_schema(c: Container, inputs: dict[str, Any]) -> dict:
    with c.database.connect() as conn:
        rows = conn.execute("SELECT name, sql FROM sqlite_master WHERE type='table' "
                            "AND name <> 'sqlite_sequence' ORDER BY name").fetchall()
    return {"tables": [{"name": r["name"], "sql": r["sql"]} for r in rows if r["name"] not in SQL_BLOCKED_TABLES]}


def run_sql(c: Container, inputs: dict[str, Any]) -> dict:
    """One read-only SELECT/WITH statement on a read-only connection, 200-row cap."""
    query = ((inputs or {}).get("query") or "").strip().rstrip(";").strip()
    if not query:
        return {"error": "Empty query"}
    if ";" in query:
        return {"error": "Only a single statement is allowed"}
    low = query.lower()
    if not (low.startswith("select") or low.startswith("with")):
        return {"error": "Only SELECT queries are allowed (read-only)"}
    for table in SQL_BLOCKED_TABLES:
        if re.search(rf"\b{re.escape(table)}\b", low):
            return {"error": f"The {table} table is not accessible"}
    try:
        conn = c.database.connect_readonly()
        try:
            cur = conn.execute(query)
            fetched = cur.fetchmany(SQL_MAX_ROWS + 1)
            columns = [d[0] for d in cur.description] if cur.description else []
        finally:
            conn.close()
    except sqlite3.Error as e:
        return {"error": f"SQL error: {e}"}
    rows = [dict(r) for r in fetched[:SQL_MAX_ROWS]]
    return {"columns": columns, "rows": rows, "row_count": len(rows), "truncated": len(fetched) > SQL_MAX_ROWS}
