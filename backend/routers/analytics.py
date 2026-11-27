"""
Analytics endpoints for Predictions and Goal Calculator pages.
These do heavier computation (regression, compound simulation) that used to
live inline in Streamlit pages.
"""
from datetime import date
from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, field_validator

from backend import database as db

router = APIRouter(prefix="/api/analytics", tags=["analytics"])

# Shortest period whose return is annualized; shorter ones are mostly noise.
MIN_RETURN_DAYS = 365


def _compute_cagr_data(df, tx_df=None) -> dict:
    """
    Given a balances DataFrame (from db.get_balances_df()), compute per-account
    CAGR, aggregate by account_type, and return a weighted portfolio return.
    Returns dict with keys: accounts, by_type, weighted_annual_return_pct.
    Returns empty dict (accounts=[], by_type=[], weighted=0) when data is sparse.

    Applies Modified Dietz with end-of-day external flows, then annualizes the
    period result. Internal brokerage trades and distributions are not external
    funding. These are estimates: incomplete funding history and different
    measurement periods limit comparability across accounts.

    An account is only measured where its funding is actually visible:
    - accounts with no transactions at all are excluded — payroll-funded
      accounts (ESPP, RSU, pension) would otherwise report every contribution
      as market return;
    - measurement starts at the first snapshot on/after the first transaction,
      since flows before the transaction history began are unknown;
    - periods under a year are excluded rather than annualized, which would
      amplify noise (a +3% month is not a +43% year).
    Excluded accounts are listed under ``excluded`` with the reason.
    """
    import pandas as pd

    df = df[df["date"] <= date.today().isoformat()].copy()
    df["date"] = pd.to_datetime(df["date"])

    tx_indexed: dict = {}
    if tx_df is not None and not tx_df.empty:
        tx_copy = tx_df.copy()
        tx_copy["date"] = pd.to_datetime(tx_copy["date"])
        tx_copy["flow"] = tx_copy["amount_base"].fillna(tx_copy["amount"])
        for acc_id, grp_tx in tx_copy.groupby("account_id"):
            tx_indexed[int(acc_id)] = grp_tx

    transfer_categories = db.get_transfer_category_names() - {"Trade"}
    accounts = []
    excluded = []
    for (account_id, account_name, account_type), grp in df.groupby(
        ["account_id", "account", "account_type"]
    ):
        grp = grp.sort_values("date")
        acc_tx = tx_indexed.get(int(account_id))
        if acc_tx is None:
            excluded.append({"account": account_name, "account_type": account_type, "reason": "no_transactions"})
            continue
        # Flows before the transaction history began are unknown.
        grp = grp[grp["date"] >= acc_tx["date"].min().normalize()]
        if len(grp) < 2:
            excluded.append({"account": account_name, "account_type": account_type, "reason": "short_history"})
            continue
        first, last = grp.iloc[0], grp.iloc[-1]
        days = (last["date"] - first["date"]).days
        if days < MIN_RETURN_DAYS:
            excluded.append({"account": account_name, "account_type": account_type, "reason": "short_history"})
            continue
        if first["amount_base"] <= 0:
            continue
        years = days / 365.25

        # Modified Dietz: subtract net cash flows to isolate organic growth
        period_tx = acc_tx[
            (acc_tx["date"] > first["date"]) & (acc_tx["date"] <= last["date"])
        ]
        if account_type in {"stocks", "crypto", "pension"}:
            # Trades, dividends, taxes and fees are internal portfolio
            # activity. Only funding/withdrawals are external cash flows.
            period_tx = period_tx[
                period_tx["category"].isin(transfer_categories)
                | period_tx["reference"].fillna("").str.lower().eq("deposits/withdrawals")
            ]
        else:
            period_tx = period_tx[~period_tx["category"].isin({"Trade", "Dividends"})]
        net_flows = float(period_tx["flow"].sum())

        # Modified Dietz, with end-of-day cash flows: weight deposits by the
        # fraction of this measurement period for which they were invested.
        weighted_flows = 0.0
        if not period_tx.empty:
            weights = (last["date"] - period_tx["date"]).dt.days / days
            weighted_flows = float((period_tx["flow"] * weights).sum())
        denominator = float(first["amount_base"]) + weighted_flows
        if denominator <= 0:
            continue  # No meaningful return on non-positive invested capital.
        period_return = (float(last["amount_base"]) - float(first["amount_base"]) - net_flows) / denominator
        if period_return < -1:
            continue
        cagr = (1 + period_return) ** (1 / years) - 1
        monthly_return_pct = ((1 + cagr) ** (1 / 12) - 1) * 100
        accounts.append({
            "account": account_name,
            "account_type": account_type,
            "current_balance": round(float(last["amount_base"]), 2),
            "annual_return_pct": round(cagr * 100, 1),
            "monthly_return_pct": round(monthly_return_pct, 2),
            "data_points": len(grp),
            "first_date": str(first["date"].date()),
            "latest_date": str(last["date"].date()),
        })

    # Aggregate by account type (weighted by current balance)
    type_map: dict = {}
    for a in accounts:
        t = a["account_type"]
        if t not in type_map:
            type_map[t] = {"total_balance": 0.0, "weighted_return_sum": 0.0}
        type_map[t]["total_balance"] += a["current_balance"]
        type_map[t]["weighted_return_sum"] += a["annual_return_pct"] * a["current_balance"]

    by_type = [
        {
            "account_type": t,
            "total_balance": round(v["total_balance"], 2),
            "annual_return_pct": round(v["weighted_return_sum"] / v["total_balance"], 1)
            if v["total_balance"] > 0 else 0.0,
        }
        for t, v in type_map.items()
    ]
    by_type.sort(key=lambda x: x["total_balance"], reverse=True)

    total_balance = sum(a["current_balance"] for a in accounts)
    if total_balance > 0:
        weighted = sum(a["annual_return_pct"] * a["current_balance"] for a in accounts) / total_balance
    else:
        weighted = 0.0

    return {
        "accounts": sorted(accounts, key=lambda x: x["current_balance"], reverse=True),
        "by_type": by_type,
        "weighted_annual_return_pct": round(weighted, 1),
        "excluded": excluded,
    }


# ── Per-account CAGR returns ──────────────────────────────────────────────────

@router.get("/account-returns")
def account_returns():
    df = db.get_balances_df()
    if df.empty:
        raise HTTPException(status_code=422, detail="No balance data — add at least one snapshot on the Accounts page")
    tx_df = db.get_transactions_df()
    result = _compute_cagr_data(df, tx_df)
    result["currency"] = db.get_base_currency()
    return result


# ── Net worth regression forecast ─────────────────────────────────────────────

@router.get("/forecast")
def forecast(months_ahead: int = Query(default=12, ge=1, le=120)):
    import numpy as np
    import pandas as pd
    from dateutil.relativedelta import relativedelta
    df = db.get_balances_df()
    if df.empty or len(df) < 2:
        raise HTTPException(status_code=422, detail="Not enough balance data for forecasting (need at least 2 monthly snapshots)")

    df = df[df["date"] <= date.today().isoformat()].copy()
    df["date"] = pd.to_datetime(df["date"])
    df = df.sort_values("date")

    # Accounts snapshot at different frequencies (e.g. IB daily, others monthly).
    # Naively summing every row in a calendar month double/under-counts — instead,
    # take each account's latest known balance per month and forward-fill gaps,
    # then sum across accounts (same approach as the Dashboard net-worth chart).
    df["month"] = df["date"].dt.to_period("M")
    months = sorted(df["month"].unique())
    if len(months) < 2:
        raise HTTPException(422, "Forecasting needs snapshots in at least two different months")
    pivot = df.pivot_table(index="month", columns="account_id", values="amount_base", aggfunc="last")
    pivot = pivot.reindex(pd.period_range(months[0], months[-1], freq="M")).ffill().fillna(0)
    monthly = pd.DataFrame({
        "date": [m.to_timestamp() for m in pivot.index],
        "amount_base": pivot.sum(axis=1).values,
    })

    x = np.arange(len(monthly))
    y = monthly["amount_base"].values
    coeffs = np.polyfit(x, y, 1)
    slope, intercept = coeffs

    future_x = np.arange(len(monthly), len(monthly) + months_ahead)
    future_dates = [monthly["date"].iloc[-1] + relativedelta(months=i+1) for i in range(months_ahead)]

    return {
        "historical": [
            {"date": str(r["date"].date()), "amount": round(float(r["amount_base"]), 2)}
            for _, r in monthly.iterrows()
        ],
        "forecast": [
            {"date": str(d.date()), "amount": round(float(slope * xi + intercept), 2)}
            for d, xi in zip(future_dates, future_x)
        ],
        "monthly_growth": round(float(slope), 2),
        "currency": db.get_base_currency(),
    }


# ── FIRE / goal calculator ─────────────────────────────────────────────────────
#
# Everything here is in today's money: target, expenses and contributions are
# entered in today's euros, so balances grow at *real* rates
# ((1 + nominal) / (1 + inflation) - 1) and contributions stay flat in real
# terms (i.e. they rise with inflation in nominal terms). Mixing a nominal
# return with a target in today's euros overstates progress by years.

# Account types that hold cash-like balances: they earn the cash rate, not the
# market rate, and new savings are assumed to be invested rather than parked.
CASH_ACCOUNT_TYPES = {"liquid", "credit_card", "cash"}


def _real_monthly_rate(nominal_pct: float, inflation_pct: float) -> float:
    real_annual = (1 + nominal_pct / 100) / (1 + inflation_pct / 100) - 1
    return (1 + real_annual) ** (1 / 12) - 1


def _estimate_monthly_savings(bal_df, tx_df, invested_return_pct: float, cash_return_pct: float) -> dict:
    """Monthly savings from every source we can see, in base currency.

    1. Accounts with transactions: income - spending over the last 12 completed
       months (transfers excluded, so tredicesima/bonuses count once a year).
       Dividends are removed — they are investment return, already in the rate.
    2. Net transfers out of those accounts (excluding brokerage trades): money
       moved into accounts we have no transactions for. It was counted as
       saved in (1) and reappears in (3), so it is subtracted once.
    3. Accounts with no transactions (payroll ESPP/RSU, pension…): balance
       change over the last ~12 months minus the growth the scenario rate
       would explain. Noisy for single stocks, but otherwise these
       contributions are invisible.
    """
    import pandas as pd
    from dateutil.relativedelta import relativedelta

    today = date.today()
    averages = db.get_transaction_cash_flow_averages(12)
    months = averages["months"]
    window_end = today.replace(day=1)
    window_start = window_end - relativedelta(months=months)

    tracked_ids: set[int] = set()
    dividends = transfers = 0.0
    if tx_df is not None and not tx_df.empty:
        tracked_ids = {int(a) for a in tx_df["account_id"].dropna().unique()}
        flow = tx_df["amount_base"].fillna(tx_df["amount"])
        in_window = (tx_df["date"] >= window_start.isoformat()) & (tx_df["date"] < window_end.isoformat())
        dividends = float(flow[in_window & tx_df["category"].eq("Dividends")].sum())
        transfer_names = db.get_transfer_category_names() - {"Trade"}
        transfers = float(flow[in_window & tx_df["category"].isin(transfer_names)].sum())

    from_transactions = (averages["income"] - averages["spending"] - dividends / months) if months else 0.0
    to_untracked = transfers / months if months else 0.0

    untracked = []
    bal = bal_df.copy()
    bal["date"] = pd.to_datetime(bal["date"])
    start_cutoff = pd.Timestamp(today - relativedelta(months=12))
    for (account_id, name, account_type), grp in bal.groupby(["account_id", "account", "account_type"]):
        if int(account_id) in tracked_ids:
            continue
        grp = grp.sort_values("date")
        latest = grp.iloc[-1]
        if latest["date"] < start_cutoff:
            continue  # stale: nothing observed in the last year
        prior = grp[grp["date"] <= start_cutoff]
        start = prior.iloc[-1] if not prior.empty else grp.iloc[0]
        days = (latest["date"] - start["date"]).days
        if days < 60:
            continue
        rate = cash_return_pct if account_type in CASH_ACCOUNT_TYPES else invested_return_pct
        expected = float(start["amount_base"]) * (1 + rate / 100) ** (days / 365.25)
        monthly = (float(latest["amount_base"]) - expected) / (days / 30.4375)
        untracked.append({
            "account": name,
            "account_type": account_type,
            "monthly": round(monthly, 2),
            "since": str(start["date"].date()),
        })

    total = from_transactions + to_untracked + sum(u["monthly"] for u in untracked)
    return {
        "total": max(0.0, total),
        "from_transactions": round(from_transactions, 2),
        "to_untracked_accounts": round(to_untracked, 2),
        "untracked_accounts": sorted(untracked, key=lambda u: -abs(u["monthly"])),
        "months": months,
    }


class FireParams(BaseModel):
    target_amount: float
    annual_return_pct: float = 7.0       # nominal, on invested assets
    cash_return_pct: float = 2.0         # nominal, on cash-like accounts
    inflation_pct: float = 2.0
    monthly_contribution: float | None = None   # today's money
    withdrawal_rate_pct: float = 4.0
    monthly_expenses: float | None = None       # today's money

    @field_validator("withdrawal_rate_pct")
    @classmethod
    def withdrawal_rate_must_be_positive(cls, v: float) -> float:
        if v <= 0:
            raise ValueError("withdrawal_rate_pct must be greater than 0")
        return v

    @field_validator("annual_return_pct", "cash_return_pct", "inflation_pct")
    @classmethod
    def rate_must_be_above_minus_100(cls, v: float) -> float:
        if v <= -100:
            raise ValueError("rates must be greater than -100%")
        return v


@router.post("/fire")
def fire_projection(params: FireParams):
    import pandas as pd
    from dateutil.relativedelta import relativedelta
    df = db.get_balances_df()
    if df.empty:
        raise HTTPException(status_code=422, detail="No balance data — add at least one snapshot on the Accounts page")

    df = df[df["date"] <= date.today().isoformat()].copy()
    if df.empty:
        raise HTTPException(422, "No balance snapshots on or before today")
    df["date"] = pd.to_datetime(df["date"])
    latest = df.sort_values("date").groupby("account_id").last()
    is_cash = latest["account_type"].isin(CASH_ACCOUNT_TYPES)
    cash = float(latest.loc[is_cash, "amount_base"].sum())
    invested = float(latest.loc[~is_cash, "amount_base"].sum())
    current_nw = cash + invested

    tx_df = db.get_transactions_df()
    savings = _estimate_monthly_savings(df, tx_df, params.annual_return_pct, params.cash_return_pct)
    monthly_contrib = params.monthly_contribution
    if monthly_contrib is None:
        monthly_contrib = savings["total"]

    r_invested = _real_monthly_rate(params.annual_return_pct, params.inflation_pct)
    r_cash = _real_monthly_rate(params.cash_return_pct, params.inflation_pct)

    # New savings go to the invested pool; cash keeps earning the cash rate.
    projection = []
    target_month = 0 if current_nw >= params.target_amount else None
    for i in range(600):
        invested = invested * (1 + r_invested) + monthly_contrib
        cash = cash * (1 + r_cash)
        balance = invested + cash
        d = date.today() + relativedelta(months=i + 1)
        projection.append({"date": d.isoformat(), "amount": round(balance, 2)})
        if target_month is None and balance >= params.target_amount:
            target_month = i + 1

    averages = db.get_transaction_cash_flow_averages(12)
    detected_expenses = averages["spending"]
    monthly_expenses = params.monthly_expenses if params.monthly_expenses is not None else detected_expenses
    fire_number = monthly_expenses * 12 / (params.withdrawal_rate_pct / 100)

    cagr_data = _compute_cagr_data(df, tx_df)
    detected_return_pct = cagr_data["weighted_annual_return_pct"] if cagr_data["accounts"] else None

    start_cash = float(latest.loc[is_cash, "amount_base"].sum())
    start_invested = current_nw - start_cash
    to_annual = lambda m: ((1 + m) ** 12 - 1) * 100  # noqa: E731
    blended = (
        (start_invested * to_annual(r_invested) + start_cash * to_annual(r_cash)) / current_nw
        if current_nw > 0 and start_invested >= 0 and start_cash >= 0 else to_annual(r_invested)
    )
    shown_months = min(600, max(240, (target_month or 0) + 12))

    return {
        "current_nw": round(current_nw, 2),
        "invested": round(start_invested, 2),
        "cash": round(start_cash, 2),
        "monthly_contribution": round(monthly_contrib, 2),
        "monthly_expenses": round(monthly_expenses, 2),
        "fire_number": round(fire_number, 2),
        "target_amount": params.target_amount,
        "months_to_target": target_month,
        "years_to_target": round(target_month / 12, 1) if target_month is not None else None,
        "real_return_pct": round(to_annual(r_invested), 2),
        "real_cash_return_pct": round(to_annual(r_cash), 2),
        "blended_real_return_pct": round(blended, 2),
        "projection": projection[:shown_months],  # today's money
        "currency": db.get_base_currency(),
        # Auto-detected from transaction/balance history (informational, for UI display)
        "detected_income": round(averages["income"], 2),
        "detected_expenses": round(detected_expenses, 2),
        "detected_savings": savings,
        "detected_return_pct": detected_return_pct,
        "detected_return_excluded": cagr_data["excluded"],
    }
