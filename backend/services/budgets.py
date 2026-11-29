"""Monthly budgets: per-category spending caps with optional rollover.

Spending: amount < 0 in base currency, transfer categories excluded — the same
definition as every other spending figure in the app (TransactionRepository).
Rollover carry is derived on read from start_month; nothing is stored, so
editing the amount or the rollover flag recomputes history retroactively.
"""
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from backend.budget_math import budget_status, shift_month
from backend.domain import TOTAL_BUDGET, Budget
from backend.errors import InvalidInput, NotFound

if TYPE_CHECKING:
    from backend.container import Container


def current_month(c: Container) -> str:
    return c.clock.today().strftime("%Y-%m")


def category_spend(c: Container, start_month: str | None = None, end_month: str | None = None,
                   categories: list[str] | None = None) -> dict[str, dict[str, float]]:
    return c.transactions.monthly_spend_by_category(c.clock.today().isoformat(), c.categories.transfer_names(),
                                                    start_month, end_month, categories)


def total_spend(c: Container, start_month: str | None = None, end_month: str | None = None) -> dict[str, float]:
    return c.transactions.monthly_total_spend(c.clock.today().isoformat(), c.categories.transfer_names(),
                                              start_month, end_month)


def validate_category(c: Container, category_name: str) -> None:
    if category_name == TOTAL_BUDGET:
        return  # reserved "All spending" budget — not a real category
    cat = next((x for x in c.categories.all() if x.name == category_name), None)
    if cat is None:
        raise NotFound(f"Category '{category_name}' not found")
    if cat.is_income or cat.is_transfer:
        raise InvalidInput("Cannot budget an income/transfer category — budgets are spending caps")


def _spend_maps(c: Container, budgets: list[Budget], start: str, end: str):
    by_cat = category_spend(c, start, end, [b.category_name for b in budgets if b.category_name != TOTAL_BUDGET])
    total = total_spend(c, start, end) if any(b.category_name == TOTAL_BUDGET for b in budgets) else {}
    return by_cat, total


def _spend_for(b: Budget, by_cat: dict, total: dict) -> dict[str, float]:
    return total if b.category_name == TOTAL_BUDGET else by_cat.get(b.category_name, {})


def budget_row(b: Budget, spend: dict[str, float], colors: dict[str, str], month: str) -> dict:
    is_total = b.category_name == TOTAL_BUDGET
    return {"id": b.id, "category_name": b.category_name, "monthly_amount": b.monthly_amount,
            "rollover": b.rollover, "start_month": b.start_month, "active": b.active,
            "category_color": None if is_total else colors.get(b.category_name),
            "orphaned": False if is_total else b.category_name not in colors,
            **budget_status(b, spend, month)}


def _colors(c: Container) -> dict[str, str]:
    return {cat.name: cat.color for cat in c.categories.all()}


def overview(c: Container) -> dict:
    month = current_month(c)
    budgets = c.budgets.all()
    by_cat, total = _spend_maps(c, budgets, min(b.start_month for b in budgets), month) if budgets else ({}, {})
    colors = _colors(c)
    rows = [budget_row(b, _spend_for(b, by_cat, total), colors, month) for b in budgets]
    # Per-category totals leave out the "All spending" budget: it overlaps every
    # category, so adding it would double-count. It is returned on its own.
    active = [r for r in rows if r["active"] and r["category_name"] != TOTAL_BUDGET]
    totals = {key: round(sum(r[field] for r in active), 2)
              for key, field in (("budgeted", "monthly_amount"), ("effective", "effective"),
                                 ("spent", "spent"), ("remaining", "remaining"))}
    total_row = next((r for r in rows if r["category_name"] == TOTAL_BUDGET and r["active"]), None)
    return {"month": month, "currency": c.app_settings.base_currency(),
            "budgets": rows, "totals": totals, "total_budget": total_row}


def create(c: Container, category_name: str, monthly_amount: float, rollover: bool, active: bool) -> dict:
    validate_category(c, category_name)
    month = current_month(c)
    b = c.budgets.upsert(Budget(category_name=category_name, monthly_amount=monthly_amount,
                                rollover=rollover, start_month=month, active=active))
    if b.category_name == TOTAL_BUDGET:
        spend = total_spend(c, b.start_month, month)
    else:
        spend = category_spend(c, b.start_month, month, [b.category_name]).get(b.category_name, {})
    return budget_row(b, spend, _colors(c), month)


def update(c: Container, budget_id: int, category_name: str, monthly_amount: float, rollover: bool,
           active: bool) -> None:
    existing = next((b for b in c.budgets.all() if b.id == budget_id), None)
    if existing is None:
        raise NotFound(f"Budget {budget_id} not found")
    if category_name != existing.category_name:
        validate_category(c, category_name)
    c.budgets.upsert(Budget(id=budget_id, category_name=category_name, monthly_amount=monthly_amount,
                            rollover=rollover, start_month=existing.start_month, active=active))


def history(c: Container, months: int) -> dict:
    current = current_month(c)
    month_keys = [shift_month(current, -(months - 1 - i)) for i in range(months)]
    budgets = c.budgets.all()
    by_cat, total = (_spend_maps(c, budgets, min(min(b.start_month for b in budgets), month_keys[0]), current)
                     if budgets else ({}, {}))
    series = []
    for b in budgets:
        spend = _spend_for(b, by_cat, total)
        budget_s: list[float | None] = []
        effective_s: list[float | None] = []
        spent_s: list[float | None] = []
        for m in month_keys:
            if m < b.start_month:
                budget_s.append(None)
                effective_s.append(None)
                spent_s.append(None)
                continue
            status = budget_status(b, spend, m)
            budget_s.append(b.monthly_amount)
            effective_s.append(status["effective"])
            spent_s.append(status["spent"])
        series.append({"id": b.id, "category_name": b.category_name, "active": b.active, "rollover": b.rollover,
                       "budget": budget_s, "effective": effective_s, "spent": spent_s})
    return {"months": month_keys, "currency": c.app_settings.base_currency(), "series": series}


def suggestions(c: Container) -> dict:
    """Average monthly spend per expense category over the last 6 full months
    (current partial month excluded), to prefill budget amounts."""
    current = current_month(c)
    spend = category_spend(c, shift_month(current, -6), shift_month(current, -1))
    out: list[dict[str, Any]] = [{"category_name": cat, "avg_monthly_spend": round(sum(by_month.values()) / 6, 2),
            "months_with_data": len(by_month)} for cat, by_month in spend.items()]
    out.sort(key=lambda s: s["avg_monthly_spend"], reverse=True)
    return {"window_months": 6, "suggestions": out}
