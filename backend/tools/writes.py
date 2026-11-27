"""Guarded write tools shared by AI chat and MCP.

These functions mutate finance data, so they validate inputs and return
auditable JSON payloads describing exactly what changed.
"""
from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any

from backend.categoriser import matching_category, recategorise_all
from backend.domain import TOTAL_BUDGET, Budget, Category, KeywordRule
from backend.errors import Conflict

if TYPE_CHECKING:
    from backend.container import Container

_HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
_MATCH_FIELDS = {"description", "reference", "any"}


def _ok(payload: dict[str, Any]) -> dict:
    return {"ok": True, **payload}


def _error(message: str) -> dict:
    return {"ok": False, "error": message}


def _current_month(c: Container) -> str:
    return c.clock.today().strftime("%Y-%m")


def _category_by_name(c: Container, name: str) -> Category | None:
    normalized = name.strip().lower()
    return next((cat for cat in c.categories.all() if cat.name.lower() == normalized), None)


def _category_payload(cat: Category) -> dict[str, Any]:
    return {
        "id": cat.id,
        "name": cat.name,
        "color": cat.color,
        "is_income": cat.is_income,
        "is_transfer": cat.is_transfer,
    }


def _rule_payload(rule: KeywordRule) -> dict[str, Any]:
    return {
        "id": rule.id,
        "keyword": rule.keyword,
        "category_name": rule.category_name,
        "match_field": rule.match_field,
        "priority": rule.priority,
    }


def _budget_payload(budget: Budget) -> dict[str, Any]:
    return {
        "id": budget.id,
        "category_name": budget.category_name,
        "monthly_amount": budget.monthly_amount,
        "rollover": budget.rollover,
        "start_month": budget.start_month,
        "active": budget.active,
    }


def create_category(c: Container, inputs: dict[str, Any]) -> dict:
    inputs = inputs or {}
    name = str(inputs.get("name") or "").strip()
    color = str(inputs.get("color") or "#6b7280").strip()
    is_income = bool(inputs.get("is_income", False))
    is_transfer = bool(inputs.get("is_transfer", False))

    if not name:
        return _error("Category name is required")
    if not _HEX_COLOR_RE.match(color):
        return _error("Color must be a hex value like #6b7280")
    existing = _category_by_name(c, name)
    if existing:
        return _ok({"created": False, "category": _category_payload(existing)})

    try:
        cat = c.categories.upsert(Category(
            name=name,
            color=color,
            is_income=is_income,
            is_transfer=is_transfer,
        ))
    except Conflict:
        return _error(f"Category '{name}' already exists")
    return _ok({"created": True, "category": _category_payload(cat)})


def create_keyword_rule(c: Container, inputs: dict[str, Any]) -> dict:
    inputs = inputs or {}
    keyword = str(inputs.get("keyword") or "").strip().lower()
    category_name = str(inputs.get("category_name") or "").strip()
    match_field = str(inputs.get("match_field") or "any").strip()
    priority = int(inputs.get("priority", 0))

    if not keyword:
        return _error("Keyword is required")
    category = _category_by_name(c, category_name)
    if category is None:
        return _error(f"Category '{category_name}' not found")
    if match_field not in _MATCH_FIELDS:
        return _error("match_field must be description, reference, or any")

    existing = next(
        (
            r for r in c.categories.rules()
            if r.keyword == keyword and r.category_name == category.name and r.match_field == match_field
        ),
        None,
    )
    if existing:
        return _ok({"created": False, "rule": _rule_payload(existing)})

    try:
        rule = c.categories.upsert_rule(KeywordRule(
            keyword=keyword,
            category_name=category.name,
            match_field=match_field,
            priority=priority,
        ))
    except Conflict:
        return _error("A conflicting keyword rule already exists")
    return _ok({"created": True, "rule": _rule_payload(rule)})


def update_transaction_category(c: Container, inputs: dict[str, Any]) -> dict:
    inputs = inputs or {}
    try:
        transaction_id = int(inputs.get("transaction_id"))  # type: ignore[arg-type]  # bad input → except
    except (TypeError, ValueError):
        return _error("transaction_id must be an integer")
    category_name = str(inputs.get("category_name") or "").strip()
    category = _category_by_name(c, category_name)
    if category is None:
        return _error(f"Category '{category_name}' not found")

    row = c.transactions.get(transaction_id)
    if row is None:
        return _error(f"Transaction {transaction_id} not found")

    old_category = row["category"]
    c.transactions.update_category(transaction_id, category.name)
    return _ok({
        "transaction": {
            "id": row["id"],
            "date": row["date"],
            "description": row["description"],
            "amount": row["amount"],
            "old_category": old_category,
            "new_category": category.name,
        }
    })


def create_budget(c: Container, inputs: dict[str, Any]) -> dict:
    inputs = inputs or {}
    category_name = str(inputs.get("category_name") or "").strip()
    try:
        monthly_amount = float(inputs.get("monthly_amount"))  # type: ignore[arg-type]  # bad input → except
    except (TypeError, ValueError):
        return _error("monthly_amount must be a number greater than 0")
    rollover = bool(inputs.get("rollover", False))
    active = bool(inputs.get("active", True))

    if monthly_amount <= 0:
        return _error("monthly_amount must be greater than 0")
    if category_name == TOTAL_BUDGET:
        category_for_budget = TOTAL_BUDGET
    else:
        category = _category_by_name(c, category_name)
        if category is None:
            return _error(f"Category '{category_name}' not found")
        if category.is_income or category.is_transfer:
            return _error("Cannot budget an income/transfer category")
        category_for_budget = category.name

    existing = next((b for b in c.budgets.all() if b.category_name == category_for_budget), None)
    if existing:
        return _ok({"created": False, "budget": _budget_payload(existing)})

    try:
        budget = c.budgets.upsert(Budget(
            category_name=category_for_budget,
            monthly_amount=monthly_amount,
            rollover=rollover,
            start_month=_current_month(c),
            active=active,
        ))
    except Conflict:
        return _error(f"A budget for '{category_for_budget}' already exists")
    return _ok({"created": True, "budget": _budget_payload(budget)})


def preview_reapply_keyword_rules(c: Container, inputs: dict[str, Any]) -> dict:
    inputs = inputs or {}
    limit = max(1, min(int(inputs.get("limit", 20)), 100))
    rules = c.categories.rules()
    changes = []
    rows = c.transactions.texts()

    for row in rows:
        new_category = matching_category(row["description"], row["reference"] or "", rules)
        if new_category is not None and new_category != row["category"]:
            changes.append({
                "id": row["id"],
                "date": row["date"],
                "description": row["description"],
                "amount": row["amount"],
                "old_category": row["category"],
                "new_category": new_category,
            })

    return _ok({
        "total_changes": len(changes),
        "sample": changes[:limit],
        "truncated": len(changes) > limit,
    })


def reapply_keyword_rules(c: Container, inputs: dict[str, Any]) -> dict:
    inputs = inputs or {}
    if inputs.get("confirm") is not True:
        return _error("Set confirm=true only after the user approves the preview")
    count = recategorise_all(c.transactions, c.categories.rules())
    return _ok({"updated": count})
