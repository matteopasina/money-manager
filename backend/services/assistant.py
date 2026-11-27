"""Deterministic finance assistant analyses.

These helpers are intentionally model-free: they produce auditable facts,
evidence rows, and suggested actions that the UI or LLM can explain.
"""
from __future__ import annotations

import json
import re
from collections import Counter, defaultdict
from datetime import datetime
from typing import TYPE_CHECKING, Any, Literal

from dateutil.relativedelta import relativedelta
from pydantic import BaseModel

from backend.budget_math import budget_status
from backend.budget_math import shift_month as _month_shift
from backend.categoriser import matching_category
from backend.domain import TOTAL_BUDGET, base_amount
from backend.services.analytics import latest_per_account
from backend.services.budgets import category_spend
from backend.tools import finance

if TYPE_CHECKING:
    from backend.container import Container

UNCATEGORIZED = {None, "", "Other"}


def _is_uncategorized(value: Any) -> bool:
    return value in UNCATEGORIZED


def _merchant_key(description: str) -> str:
    text = description.lower()
    text = re.sub(r"\b\d{2,}\b", " ", text)
    text = re.sub(r"[^a-z0-9à-ÿ]+", " ", text, flags=re.IGNORECASE)
    words = [
        w for w in text.split()
        if len(w) > 2 and w not in {"pos", "card", "payment", "online", "sepa", "transfer"}
    ]
    return " ".join(words[:4]) or description.lower().strip()[:40]


_EVIDENCE = ("id", "date", "description", "amount", "amount_base", "category", "account", "account_id")


def _evidence_row(row) -> dict[str, Any]:
    return {k: row[k] for k in _EVIDENCE}


def _historical_categories(tx) -> dict[str, str]:
    # Build once per cleanup request, instead of reloading and rescanning all
    # transactions for each uncategorized merchant group.
    counts: defaultdict[str, Counter[str]] = defaultdict(Counter)
    for row in tx:
        if not _is_uncategorized(row["category"]):
            counts[str(row["description"]).lower().strip()][str(row["category"])] += 1
    return {merchant: next(iter(categories)) for merchant, categories in counts.items() if len(categories) == 1}


def _specific_description(description: str) -> bool:
    # Bank labels identify an operation type, not the recipient or its purpose.
    return bool(description.strip()) and "//" not in description and not re.search(
        r"\b(bonifico|transferencia|transfer|top.up|giroconto|ordenes|pagos|cobros)\b",
        description, re.IGNORECASE,
    )


def find_uncategorized_transactions(c: Container, limit: int = 80) -> dict[str, Any]:
    currency = c.app_settings.base_currency()
    tx = c.transactions.rows()
    if not tx:
        return {"currency": currency, "total": 0, "sampled": 0, "groups": []}

    unknown = [r for r in tx if _is_uncategorized(r["category"])]
    rows = unknown[:max(0, limit)]

    groups_by_key: dict[str, list[Any]] = defaultdict(list)
    for row in rows:
        groups_by_key[_merchant_key(str(row["description"]))].append(row)

    history = _historical_categories(tx)
    rules = c.categories.rules()
    groups = []
    for merchant, group_rows in groups_by_key.items():
        total = round(sum(abs(base_amount(r)) for r in group_rows if base_amount(r) < 0), 2)
        sample = str(group_rows[0]["description"])
        candidates = {
            matching_category(str(r["description"]), str(r["reference"] or ""), rules)
            or (history.get(str(r["description"]).lower().strip()) if _specific_description(str(r["description"])) else None)
            for r in group_rows
        }
        suggested_category = next(iter(candidates)) if len(candidates) == 1 else None
        actions = []
        descriptions = {str(r["description"]).lower().strip() for r in group_rows}
        keyword = sample.lower().strip()
        if suggested_category and len(descriptions) == 1 and _specific_description(sample):
            actions.append({
                "type": "create_keyword_rule",
                "label": f"Crea regola: {merchant} → {suggested_category}",
                "payload": {
                    "keyword": keyword,
                    "category_name": suggested_category,
                    "match_field": "description",
                    "priority": 0,
                },
            })
        groups.append({
            "merchant": merchant,
            "count": len(group_rows),
            "total_spend": total,
            "suggested_category": suggested_category,
            "evidence": [_evidence_row(r) for r in group_rows[:6]],
            "actions": actions,
        })

    groups.sort(key=lambda g: (g["count"], g["total_spend"]), reverse=True)
    return {"currency": currency, "total": len(unknown), "sampled": len(rows), "groups": groups}


def suggest_keyword_rules(c: Container, limit: int = 12) -> dict[str, Any]:
    cleanup = find_uncategorized_transactions(c, limit=200)
    suggestions = []
    for group in cleanup["groups"]:
        if not group["suggested_category"] or not group["actions"]:
            continue
        suggestions.append({
            "keyword": group["actions"][0]["payload"]["keyword"],
            "category_name": group["suggested_category"],
            "match_field": "description",
            "priority": 0,
            "evidence_count": group["count"],
            "evidence": group["evidence"],
            "action": group["actions"][0] if group["actions"] else None,
        })
        if len(suggestions) >= limit:
            break
    return {"currency": cleanup["currency"], "suggestions": suggestions}


_MONTHS_IT = ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio",
              "agosto", "settembre", "ottobre", "novembre", "dicembre"]


def _month_it(month: str) -> str:
    """'2026-10' → 'ottobre 2026' for user-facing copy."""
    try:
        year, number = month.split("-")
        return f"{_MONTHS_IT[int(number) - 1]} {year}"
    except (ValueError, IndexError):
        return month


def budget_risk_report(c: Container, month: str | None = None) -> dict[str, Any]:
    month = month or c.clock.today().strftime("%Y-%m")
    currency = c.app_settings.base_currency()
    budgets = [b for b in c.budgets.all() if b.active and b.category_name != TOTAL_BUDGET]
    spend = category_spend(c, min((b.start_month for b in budgets), default=month), month,
                           [b.category_name for b in budgets])
    risks = []
    for budget in budgets:
        status = budget_status(budget, spend.get(budget.category_name, {}), month)
        spent, pct = status["spent"], status["pct"]
        if pct is not None and pct >= 70:
            risks.append({
                "category_name": budget.category_name,
                "spent": spent,
                "monthly_amount": status["effective"],
                "remaining": status["remaining"],
                "pct": pct,
                "severity": "over" if pct >= 100 else "high" if pct >= 85 else "watch",
                "action": {
                    "type": "review_budget",
                    "label": f"Rivedi i movimenti {budget.category_name}",
                    "payload": {"category_name": budget.category_name, "month": month},
                },
            })
    risks.sort(key=lambda r: r["pct"], reverse=True)
    return {"month": month, "currency": currency, "risks": risks}


def _latest_transaction_month(c: Container) -> str:
    today = c.clock.today()
    recorded = [r["date"][:7] for r in c.transactions.rows() if r["date"] <= today.isoformat()]
    return max(recorded) if recorded else today.strftime("%Y-%m")


def monthly_review(c: Container, month: str | None = None) -> dict[str, Any]:
    month = month or _latest_transaction_month(c)
    prev_month = _month_shift(month, -1)
    currency = c.app_settings.base_currency()
    excluded = c.categories.transfer_names()
    rows = c.transactions.rows(start=prev_month + "-01", end=c.clock.today().isoformat())

    def tx_month(row) -> str:
        return str(row["date"])[:7]

    def spend_for(target_month: str) -> list[Any]:
        return [
            r for r in rows
            if tx_month(r) == target_month and base_amount(r) < 0 and r["category"] not in excluded
        ]

    def income_for(target_month: str) -> list[Any]:
        return [
            r for r in rows
            if tx_month(r) == target_month and base_amount(r) > 0 and r["category"] not in excluded
        ]

    current_spend_rows = spend_for(month)
    prev_spend_rows = spend_for(prev_month)
    current_income = round(sum(base_amount(r) for r in income_for(month)), 2)
    current_spending = round(sum(-base_amount(r) for r in current_spend_rows), 2)
    prev_spending = round(sum(-base_amount(r) for r in prev_spend_rows), 2)
    net_cash_flow = round(current_income - current_spending, 2)
    savings_rate = round(net_cash_flow / current_income * 100, 1) if current_income > 0 else None

    by_cat: dict[str, float] = defaultdict(float)
    prev_by_cat: dict[str, float] = defaultdict(float)
    for row in current_spend_rows:
        by_cat[row["category"] or "Uncategorized"] += -base_amount(row)
    for row in prev_spend_rows:
        prev_by_cat[row["category"] or "Uncategorized"] += -base_amount(row)
    top_categories = [
        {"category": cat, "spent": round(value, 2)}
        for cat, value in sorted(by_cat.items(), key=lambda item: item[1], reverse=True)[:5]
    ]
    category_changes: list[dict[str, Any]] = [
        {
            "category": cat,
            "current": round(by_cat.get(cat, 0), 2),
            "previous": round(prev_by_cat.get(cat, 0), 2),
            "change": round(by_cat.get(cat, 0) - prev_by_cat.get(cat, 0), 2),
        }
        for cat in sorted(set(by_cat) | set(prev_by_cat), key=lambda c: by_cat.get(c, 0) - prev_by_cat.get(c, 0), reverse=True)
    ][:5]

    cleanup = find_uncategorized_transactions(c, limit=50)
    budget_risks = budget_risk_report(c, month)

    sections = []
    if top_categories:
        sections.append({
            "title": "Dove spendi di più",
            "body": f"{top_categories[0]['category']} è la categoria più grande del mese.",
            "severity": "info",
            "evidence": top_categories,
            "actions": [{
                "type": "drilldown_category",
                "label": f"Mostra i movimenti {top_categories[0]['category']}",
                "payload": {"category_name": top_categories[0]["category"], "month": month},
            }],
        })
    if category_changes and category_changes[0]["change"] > 0:
        sections.append({
            "title": "Spesa in aumento",
            "body": f"{category_changes[0]['category']} è salita di {category_changes[0]['change']:,.0f} {currency} rispetto a {_month_it(prev_month)}.",
            "severity": "warning" if category_changes[0]["change"] > 200 else "info",
            "evidence": category_changes[:3],
            "actions": [],
        })
    if budget_risks["risks"]:
        sections.append({
            "title": "Budget sotto pressione",
            "body": "1 budget richiede attenzione." if len(budget_risks["risks"]) == 1 else f"{len(budget_risks['risks'])} budget richiedono attenzione.",
            "severity": "warning",
            "evidence": budget_risks["risks"][:3],
            "actions": [r["action"] for r in budget_risks["risks"][:3]],
        })
    if cleanup["total"]:
        sections.append({
            "title": "Da riordinare",
            "body": f"{cleanup['total']} movimenti sono senza categoria o in Other.",
            "severity": "warning" if cleanup["total"] >= 10 else "info",
            "evidence": cleanup["groups"][:3],
            "actions": [a for g in cleanup["groups"][:3] for a in g["actions"][:1]],
        })

    return {
        "period": month,
        "currency": currency,
        "summary": {
            "income": current_income,
            "spending": current_spending,
            "previous_spending": prev_spending,
            "net_cash_flow": net_cash_flow,
            "savings_rate": savings_rate,
        },
        "top_categories": top_categories,
        "category_changes": category_changes,
        "budget_risks": budget_risks["risks"],
        "cleanup": {"total": cleanup["total"], "groups": cleanup["groups"][:5]},
        "sections": sections,
        "guardrail": "Analisi a scopo informativo, non è una consulenza sugli investimenti.",
    }


# ── Dashboard insights ─────────────────────────────────────────────────────────

class Insight(BaseModel):
    title: str
    body: str
    severity: Literal["info", "good", "warning"] = "info"
    action_label: str | None = None
    action_prompt: str | None = None


# Matches the frontend's Intl.NumberFormat('en-GB', {style: 'currency', ...})
# output for the common currencies — symbol immediately before the number, no
# space, thousands-separated. Falls back to the ISO code for anything else,
# same as Intl does for currencies without a well-known symbol.
_CURRENCY_SYMBOLS = {"EUR": "€", "USD": "$", "GBP": "£", "JPY": "¥"}


def _money(value: float, currency: str) -> str:
    sign = "-" if value < 0 else ""
    symbol = _CURRENCY_SYMBOLS.get(currency, f"{currency} ")
    return f"{sign}{symbol}{abs(value):,.0f}"


def fallback_insights(c: Container) -> list[Insight]:
    currency = c.app_settings.base_currency()
    insights: list[Insight] = []
    today = c.clock.today()

    balances = [r for r in c.balances.rows() if r["date"] <= today.isoformat()]
    if balances:
        latest = latest_per_account(balances).values()
        total = float(sum(r["amount_base"] for r in latest))
        liquid = float(sum(r["amount_base"] for r in latest if r["account_type"] == "liquid"))
        liquid_pct = (liquid / total * 100) if total else 0
        label = "Cash buffer looks healthy" if liquid_pct >= 15 else "Cash buffer is relatively thin"
        severity: Literal["info", "good", "warning"] = "good" if liquid_pct >= 15 else "warning"
        insights.append(Insight(
            title=label,
            body=f"Liquid accounts hold {_money(liquid, currency)}, about {liquid_pct:.0f}% of your latest net worth.",
            severity=severity,
            action_label="Ask about liquidity",
            action_prompt="Review my cash buffer and explain whether my liquid allocation looks reasonable.",
        ))

    transfer_cats = c.categories.transfer_names()
    tx = [t for t in c.transactions.rows() if t["date"] <= today.isoformat()]
    if tx:
        # The last 90 days, counted from now: a day qualifies when its midnight is after now - 90 days.
        start = c.clock.local_now() - relativedelta(days=90)
        spend_by_cat: dict[str, float] = defaultdict(float)
        for t in tx:
            if datetime.fromisoformat(t["date"][:10]) >= start and base_amount(t) < 0 and (t["category"] or "") not in transfer_cats:
                spend_by_cat["Uncategorized" if t["category"] is None else t["category"]] += -base_amount(t)
        if spend_by_cat:
            top_key, top_value = sorted(sorted(spend_by_cat.items()), key=lambda kv: kv[1], reverse=True)[0]
            top_cat = str(top_key or "Uncategorized")
            insights.append(Insight(
                title=f"{top_cat} leads recent spending",
                body=f"Over the last 90 days, {top_cat} accounts for {_money(float(top_value), currency)} of spending.",
                severity="info",
                action_label="Drill into spending",
                action_prompt=f"Show me what drove {top_cat} spending over the last 90 days.",
            ))

        uncategorized = [t for t in tx if t["category"] in (None, "", "Other")]
        if len(uncategorized) >= 5:
            insights.append(Insight(
                title="Categorization needs a pass",
                body=f"{len(uncategorized)} transactions are uncategorized or marked Other. Cleaning them up will improve budgets and cash-flow analysis.",
                severity="warning",
                action_label="Plan cleanup",
                action_prompt="Find my uncategorized and Other transactions and suggest how to categorize them.",
            ))

        this_month = [t for t in tx if t["date"].startswith(today.strftime("%Y-%m"))
                      and (t["category"] or "") not in transfer_cats]
        current_income = float(sum(base_amount(t) for t in this_month if base_amount(t) > 0))
        current_spend = float(-sum(base_amount(t) for t in this_month if base_amount(t) < 0))
        if current_income > 0:
            savings_rate = (current_income - current_spend) / current_income * 100
            insights.append(Insight(
                title="This month is cash-flow positive" if savings_rate >= 0 else "This month is running negative",
                body=(f"Month-to-date income is {_money(current_income, currency)} and spending is "
                      f"{_money(current_spend, currency)}, a {savings_rate:.0f}% savings rate."),
                severity="good" if savings_rate >= 20 else "warning" if savings_rate < 0 else "info",
                action_label="Explain cash flow",
                action_prompt="Explain this month's cash flow and the biggest levers I can adjust.",
            ))

    risks = budget_risk_report(c)["risks"]
    risky = [r for r in risks if r["pct"] >= 80]
    if risky:
        risk = max(risky, key=lambda row: row["pct"])
        name, spent, cap = risk["category_name"], risk["spent"], risk["monthly_amount"]
        insights.append(Insight(
            title=f"{name} budget is heating up",
            body=f"{name} is at {_money(spent, currency)} of {_money(cap, currency)} for the month.",
            severity="warning",
            action_label="Review budget",
            action_prompt=f"Review my {name} budget and show the transactions behind it.",
        ))

    return insights[:5]


def ai_insights(c: Container, fallback: list[Insight]) -> list[Insight] | None:
    model = c.app_settings.get("llm_model", "")
    api_key = c.app_settings.get("llm_api_key", "")
    if not model:
        return None

    try:
        import litellm
        litellm.suppress_debug_info = True
        context = {
            "net_worth": finance.get_net_worth_summary(c, {}),
            "balances": finance.get_account_balances(c, {}),
            "spending": finance.get_spending_by_category(c, {"months": 3}),
            "cash_flow": finance.get_monthly_cash_flow(c, {"months": 4}),
            "trend": finance.get_net_worth_trend(c, {"months": 6}),
            "fallback_insights": [i.model_dump() for i in fallback],
        }
        messages = [
            {"role": "system", "content": (
                "You are a concise personal finance helper. Return only JSON with an 'insights' array. "
                "Create 3-5 practical insights from the provided finance data. Each insight needs title, body, "
                "severity ('info', 'good', or 'warning'), action_label, and action_prompt. Do not invent numbers. "
                "Format every amount as a currency symbol immediately before the number with thousands "
                "separators and no decimals, e.g. €181,622 or $4,887 — never 'EUR 181,622.00' or 'EUR 181622'."
            )},
            {"role": "user", "content": json.dumps(context, default=str)},
        ]
        kwargs: dict = {"model": model, "messages": messages, "response_format": {"type": "json_object"}}
        if api_key:
            kwargs["api_key"] = api_key
        response = litellm.completion(**kwargs)
        content = response.choices[0].message.content or "{}"
        data = json.loads(content)
        return [Insight(**item) for item in data.get("insights", [])][:5]
    except Exception:
        return None
