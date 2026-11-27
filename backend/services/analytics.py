"""Predictions and Goal Calculator: per-account returns (Modified Dietz,
annualised), the net-worth trend forecast and the FIRE projection."""
from __future__ import annotations

from collections import defaultdict
from datetime import date
from typing import TYPE_CHECKING

from dateutil.relativedelta import relativedelta

from backend.errors import DomainError

if TYPE_CHECKING:
    from backend.container import Container

# Shortest period whose return is annualised; shorter ones are mostly noise.
MIN_RETURN_DAYS = 365
# Cash-like account types earn the cash rate, not the market rate, and new
# savings are assumed to be invested rather than parked there.
CASH_ACCOUNT_TYPES = {"liquid", "credit_card", "cash"}
INVESTMENT_TYPES = {"stocks", "crypto", "pension"}


class NotEnoughData(DomainError):
    """422: the calculation needs more balance history."""


def _day(value: str) -> date:
    return date.fromisoformat(value[:10])


def _flow(t: dict) -> float:
    return t["amount"] if t["amount_base"] is None else t["amount_base"]


def _by_account(rows: list[dict]) -> dict[tuple, list[dict]]:
    """Rows grouped by (account_id, account, account_type), keys sorted, rows by date."""
    groups: dict[tuple, list[dict]] = defaultdict(list)
    for r in rows:
        groups[(r["account_id"], r["account"], r["account_type"])].append(r)
    return {k: sorted(groups[k], key=lambda r: r["date"]) for k in sorted(groups)}


def latest_per_account(rows: list[dict]) -> dict[int, dict]:
    """Each account's most recent snapshot, by account id."""
    latest: dict[int, dict] = {}
    for r in sorted(rows, key=lambda r: r["date"]):
        latest[r["account_id"]] = r
    return dict(sorted(latest.items()))


def _balances_until_today(c: Container) -> list[dict]:
    today = c.clock.today().isoformat()
    return [r for r in c.balances.rows() if r["date"] <= today]


def account_returns_data(c: Container, balances: list[dict], transactions: list[dict]) -> dict:
    """Per-account CAGR, aggregated by account type, and a balance-weighted return.

    Modified Dietz with end-of-day external flows, then annualised. Internal
    brokerage trades and distributions are not external funding. An account is
    only measured where its funding is visible: accounts with no transactions
    are excluded (payroll-funded ESPP/RSU/pension would report contributions
    as return); measurement starts at the first snapshot on/after the first
    transaction; periods under a year are excluded rather than annualised.
    """
    today = c.clock.today().isoformat()
    balances = [b for b in balances if b["date"] <= today]
    tx_by_account: dict[int, list[dict]] = defaultdict(list)
    for t in transactions:
        tx_by_account[int(t["account_id"])].append(t)
    transfer_categories = c.categories.transfer_names() - {"Trade"}
    accounts, excluded = [], []
    for (account_id, name, account_type), snaps in _by_account(balances).items():
        acc_tx = tx_by_account.get(int(account_id))
        if acc_tx is None:
            excluded.append({"account": name, "account_type": account_type, "reason": "no_transactions"})
            continue
        first_tx = min(t["date"][:10] for t in acc_tx)
        snaps = [s for s in snaps if s["date"] >= first_tx]
        if len(snaps) < 2 or (_day(snaps[-1]["date"]) - _day(snaps[0]["date"])).days < MIN_RETURN_DAYS:
            excluded.append({"account": name, "account_type": account_type, "reason": "short_history"})
            continue
        first, last = snaps[0], snaps[-1]
        start, end = _day(first["date"]), _day(last["date"])
        days = (end - start).days
        if first["amount_base"] <= 0:
            continue
        period = [t for t in acc_tx if start < _day(t["date"]) <= end]
        if account_type in INVESTMENT_TYPES:
            # Trades, dividends, taxes and fees are internal portfolio activity;
            # only funding and withdrawals are external cash flows.
            period = [t for t in period if t["category"] in transfer_categories
                      or (t["reference"] or "").lower() == "deposits/withdrawals"]
        else:
            period = [t for t in period if t["category"] not in {"Trade", "Dividends"}]
        net_flows = float(sum(_flow(t) for t in period))
        # Weight each deposit by the share of the period it was invested.
        weighted_flows = float(sum(_flow(t) * ((end - _day(t["date"])).days / days) for t in period))
        denominator = float(first["amount_base"]) + weighted_flows
        if denominator <= 0:
            continue  # no meaningful return on non-positive invested capital
        period_return = (float(last["amount_base"]) - float(first["amount_base"]) - net_flows) / denominator
        if period_return < -1:
            continue
        cagr = (1 + period_return) ** (1 / (days / 365.25)) - 1
        accounts.append({
            "account": name, "account_type": account_type,
            "current_balance": round(float(last["amount_base"]), 2),
            "annual_return_pct": round(cagr * 100, 1),
            "monthly_return_pct": round(((1 + cagr) ** (1 / 12) - 1) * 100, 2),
            "data_points": len(snaps), "first_date": first["date"][:10], "latest_date": last["date"][:10],
        })

    type_map: dict[str, dict[str, float]] = {}
    for a in accounts:
        t = type_map.setdefault(a["account_type"], {"total_balance": 0.0, "weighted_return_sum": 0.0})
        t["total_balance"] += a["current_balance"]
        t["weighted_return_sum"] += a["annual_return_pct"] * a["current_balance"]
    by_type = sorted(({"account_type": t, "total_balance": round(v["total_balance"], 2),
                       "annual_return_pct": round(v["weighted_return_sum"] / v["total_balance"], 1)
                       if v["total_balance"] > 0 else 0.0} for t, v in type_map.items()),
                     key=lambda x: x["total_balance"], reverse=True)
    total = sum(a["current_balance"] for a in accounts)
    weighted = sum(a["annual_return_pct"] * a["current_balance"] for a in accounts) / total if total > 0 else 0.0
    return {"accounts": sorted(accounts, key=lambda x: x["current_balance"], reverse=True), "by_type": by_type,
            "weighted_annual_return_pct": round(weighted, 1), "excluded": excluded}


def account_returns(c: Container) -> dict:
    balances = c.balances.rows()
    if not balances:
        raise NotEnoughData("No balance data — add at least one snapshot on the Accounts page")
    result = account_returns_data(c, balances, c.transactions.rows())
    return {**result, "currency": c.app_settings.base_currency()}


def linear_fit(ys: list[float]) -> tuple[float, float]:
    """Least-squares line through (0, y0), (1, y1), ...: (slope, intercept)."""
    n = len(ys)
    x_mean, y_mean = (n - 1) / 2, sum(ys) / n
    sxx = sum((x - x_mean) ** 2 for x in range(n))
    slope = sum((x - x_mean) * (y - y_mean) for x, y in enumerate(ys)) / sxx
    return slope, y_mean - slope * x_mean


def monthly_net_worth(rows: list[dict]) -> list[tuple[date, float]]:
    """(first day of month, net worth) from the first to the last month with a
    snapshot: each account's latest balance in a month, carried forward through
    months it was not updated, summed across accounts. Accounts snapshot at
    different frequencies, so summing raw rows would double/under-count."""
    last_in_month: dict[tuple[str, int], float] = {}
    for r in sorted(rows, key=lambda r: r["date"]):
        last_in_month[(r["date"][:7], r["account_id"])] = r["amount_base"]
    months = sorted({m for m, _ in last_in_month})
    accounts = sorted({a for _, a in last_in_month})
    current = {a: 0.0 for a in accounts}
    out, month = [], _day(months[0] + "-01")
    while month.strftime("%Y-%m") <= months[-1]:
        key = month.strftime("%Y-%m")
        for a in accounts:
            if (key, a) in last_in_month:
                current[a] = last_in_month[(key, a)]
        out.append((month, float(sum(current[a] for a in accounts))))
        month += relativedelta(months=1)
    return out


def forecast(c: Container, months_ahead: int) -> dict:
    balances = c.balances.rows()
    if len(balances) < 2:
        raise NotEnoughData("Not enough balance data for forecasting (need at least 2 monthly snapshots)")
    today = c.clock.today().isoformat()
    rows = [r for r in balances if r["date"] <= today]
    if len({r["date"][:7] for r in rows}) < 2:
        raise NotEnoughData("Forecasting needs snapshots in at least two different months")
    monthly = monthly_net_worth(rows)
    slope, intercept = linear_fit([amount for _, amount in monthly])
    n = len(monthly)
    return {
        "historical": [{"date": d.isoformat(), "amount": round(amount, 2)} for d, amount in monthly],
        "forecast": [{"date": (monthly[-1][0] + relativedelta(months=i + 1)).isoformat(),
                      "amount": round(float(slope * (n + i) + intercept), 2)} for i in range(months_ahead)],
        "monthly_growth": round(float(slope), 2),
        "currency": c.app_settings.base_currency(),
    }


# ── FIRE / goal calculator ─────────────────────────────────────────────────────
#
# Everything is in today's money: target, expenses and contributions are
# entered in today's euros, so balances grow at *real* rates
# ((1 + nominal) / (1 + inflation) - 1) and contributions stay flat in real
# terms. Mixing a nominal return with a target in today's euros overstates
# progress by years.

def real_monthly_rate(nominal_pct: float, inflation_pct: float) -> float:
    real_annual = (1 + nominal_pct / 100) / (1 + inflation_pct / 100) - 1
    return (1 + real_annual) ** (1 / 12) - 1


def estimate_monthly_savings(c: Container, balances: list[dict], transactions: list[dict],
                             invested_return_pct: float, cash_return_pct: float) -> dict:
    """Monthly savings from every source we can see, in base currency.

    1. Accounts with transactions: income - spending over the last 12 completed
       months (transfers excluded, so bonuses count once a year), dividends
       removed — they are investment return, already in the rate.
    2. Net transfers out of those accounts (brokerage trades excluded): money
       moved into accounts without transactions. Counted as saved in (1) and
       again in (3), so it is subtracted once.
    3. Accounts without transactions (payroll ESPP/RSU, pension…): balance
       change over the last ~12 months minus the growth the scenario rate
       explains. Noisy for single stocks, but otherwise invisible.
    """
    today = c.clock.today()
    averages = c.transactions.cash_flow_averages(today, 12)
    months = averages["months"]
    window_end = today.replace(day=1)
    window_start = (window_end - relativedelta(months=months)).isoformat()
    tracked_ids = {int(t["account_id"]) for t in transactions}
    in_window = [t for t in transactions if window_start <= t["date"] < window_end.isoformat()]
    transfer_names = c.categories.transfer_names() - {"Trade"}
    dividends = float(sum(_flow(t) for t in in_window if t["category"] == "Dividends"))
    transfers = float(sum(_flow(t) for t in in_window if t["category"] in transfer_names))
    from_transactions = (averages["income"] - averages["spending"] - dividends / months) if months else 0.0
    to_untracked = transfers / months if months else 0.0

    cutoff = (today - relativedelta(months=12)).isoformat()
    untracked = []
    for (account_id, name, account_type), snaps in _by_account(balances).items():
        if int(account_id) in tracked_ids:
            continue
        latest = snaps[-1]
        if latest["date"] < cutoff:
            continue  # stale: nothing observed in the last year
        prior = [s for s in snaps if s["date"] <= cutoff]
        start = prior[-1] if prior else snaps[0]
        days = (_day(latest["date"]) - _day(start["date"])).days
        if days < 60:
            continue
        rate = cash_return_pct if account_type in CASH_ACCOUNT_TYPES else invested_return_pct
        expected = float(start["amount_base"]) * (1 + rate / 100) ** (days / 365.25)
        untracked.append({"account": name, "account_type": account_type,
                          "monthly": round((float(latest["amount_base"]) - expected) / (days / 30.4375), 2),
                          "since": start["date"][:10]})
    total = from_transactions + to_untracked + sum(u["monthly"] for u in untracked)
    return {"total": max(0.0, total), "from_transactions": round(from_transactions, 2),
            "to_untracked_accounts": round(to_untracked, 2),
            "untracked_accounts": sorted(untracked, key=lambda u: -abs(u["monthly"])), "months": months}


def fire_projection(c: Container, p) -> dict:
    if not c.balances.rows():
        raise NotEnoughData("No balance data — add at least one snapshot on the Accounts page")
    balances = _balances_until_today(c)
    if not balances:
        raise NotEnoughData("No balance snapshots on or before today")
    latest = latest_per_account(balances).values()
    start_cash = float(sum(r["amount_base"] for r in latest if r["account_type"] in CASH_ACCOUNT_TYPES))
    start_invested_raw = float(sum(r["amount_base"] for r in latest if r["account_type"] not in CASH_ACCOUNT_TYPES))
    current_nw = start_cash + start_invested_raw

    transactions = c.transactions.rows()
    savings = estimate_monthly_savings(c, balances, transactions, p.annual_return_pct, p.cash_return_pct)
    monthly_contrib = savings["total"] if p.monthly_contribution is None else p.monthly_contribution
    r_invested = real_monthly_rate(p.annual_return_pct, p.inflation_pct)
    r_cash = real_monthly_rate(p.cash_return_pct, p.inflation_pct)

    # New savings go to the invested pool; cash keeps earning the cash rate.
    today = c.clock.today()
    invested, cash = start_invested_raw, start_cash
    projection = []
    target_month = 0 if current_nw >= p.target_amount else None
    for i in range(600):
        invested = invested * (1 + r_invested) + monthly_contrib
        cash = cash * (1 + r_cash)
        balance = invested + cash
        projection.append({"date": (today + relativedelta(months=i + 1)).isoformat(), "amount": round(balance, 2)})
        if target_month is None and balance >= p.target_amount:
            target_month = i + 1

    averages = c.transactions.cash_flow_averages(today, 12)
    detected_expenses = averages["spending"]
    monthly_expenses = p.monthly_expenses if p.monthly_expenses is not None else detected_expenses
    cagr = account_returns_data(c, balances, transactions)
    start_invested = current_nw - start_cash

    def to_annual(m: float) -> float:
        return ((1 + m) ** 12 - 1) * 100
    blended = ((start_invested * to_annual(r_invested) + start_cash * to_annual(r_cash)) / current_nw
               if current_nw > 0 and start_invested >= 0 and start_cash >= 0 else to_annual(r_invested))
    return {
        "current_nw": round(current_nw, 2),
        "invested": round(start_invested, 2),
        "cash": round(start_cash, 2),
        "monthly_contribution": round(monthly_contrib, 2),
        "monthly_expenses": round(monthly_expenses, 2),
        "fire_number": round(monthly_expenses * 12 / (p.withdrawal_rate_pct / 100), 2),
        "target_amount": p.target_amount,
        "months_to_target": target_month,
        "years_to_target": round(target_month / 12, 1) if target_month is not None else None,
        "real_return_pct": round(to_annual(r_invested), 2),
        "real_cash_return_pct": round(to_annual(r_cash), 2),
        "blended_real_return_pct": round(blended, 2),
        "projection": projection[:min(600, max(240, (target_month or 0) + 12))],   # today's money
        "currency": c.app_settings.base_currency(),
        # Auto-detected from transaction/balance history (informational, for the UI)
        "detected_income": round(averages["income"], 2),
        "detected_expenses": round(detected_expenses, 2),
        "detected_savings": savings,
        "detected_return_pct": cagr["weighted_annual_return_pct"] if cagr["accounts"] else None,
        "detected_return_excluded": cagr["excluded"],
    }
