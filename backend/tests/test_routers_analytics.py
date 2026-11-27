import pytest


def test_fire_rejects_zero_withdrawal_rate(client):
    resp = client.post("/api/analytics/fire", json={
        "target_amount": 1000000,
        "withdrawal_rate_pct": 0,
    })
    assert resp.status_code == 422


def test_fire_rejects_negative_withdrawal_rate(client):
    resp = client.post("/api/analytics/fire", json={
        "target_amount": 1000000,
        "withdrawal_rate_pct": -1,
    })
    assert resp.status_code == 422


def test_fire_returns_error_when_no_data(client):
    resp = client.post("/api/analytics/fire", json={"target_amount": 1000000})
    assert resp.status_code == 422


def test_fire_projection_with_data(client):
    # Seed an account and balance
    acc = client.post("/api/accounts", json={"name": "Test", "currency": "EUR", "account_type": "liquid"}).json()
    client.post("/api/balances", json={
        "account_id": acc["id"], "date": "2024-01-01",
        "amount_native": 50000, "amount_base": 50000,
    })
    resp = client.post("/api/analytics/fire", json={
        "target_amount": 1000000,
        "annual_return_pct": 7.0,
        "monthly_contribution": 500,
        "withdrawal_rate_pct": 4.0,
        "monthly_expenses": 2000,
    })
    assert resp.status_code == 200
    data = resp.json()
    assert "current_nw" in data
    assert data["current_nw"] == pytest.approx(50000)
    assert data["fire_number"] > 0
    assert len(data["projection"]) > 0


def test_forecast_returns_error_when_no_data(client):
    resp = client.get("/api/analytics/forecast")
    assert resp.status_code == 422


# ── Goal planner: real terms, asset pools, savings detection ─────────────────

from datetime import date as _date

from dateutil.relativedelta import relativedelta

from backend import database as db


def _tx(account, day, amount, category=None):
    db.insert_transactions([{'account_id': account, 'date': day, 'amount': amount, 'amount_base': amount,
                             'category': category, 'description': 'Synthetic', 'reference': ''}])


def _fire(client, **body):
    resp = client.post('/api/analytics/fire', json={'target_amount': 10_000_000, **body})
    assert resp.status_code == 200, resp.text
    return resp.json()


def test_fire_compounds_monthly_at_the_effective_annual_rate(client):
    acc = db.add_account('Broker', 'EUR', 'stocks').id
    db.upsert_balances([(acc, '2024-01-01', 1000, 1000)])
    data = _fire(client, annual_return_pct=12, inflation_pct=0, monthly_contribution=0)
    # 12% a year is 12% a year, not (1 + 0.12/12)^12 - 1 = 12.68%.
    assert data['projection'][11]['amount'] == pytest.approx(1120, abs=0.01)


def test_fire_projects_in_todays_money(client):
    acc = db.add_account('Broker', 'EUR', 'stocks').id
    db.upsert_balances([(acc, '2024-01-01', 1000, 1000)])
    data = _fire(client, annual_return_pct=7, inflation_pct=2, monthly_contribution=0)
    assert data['projection'][11]['amount'] == pytest.approx(1000 * 1.07 / 1.02, abs=0.01)
    assert data['real_return_pct'] == pytest.approx((1.07 / 1.02 - 1) * 100, abs=0.01)


def test_fire_grows_cash_at_cash_rate_and_invests_contributions(client):
    bank = db.add_account('Bank', 'EUR', 'liquid').id
    broker = db.add_account('Broker', 'EUR', 'stocks').id
    db.upsert_balances([(bank, '2024-01-01', 1000, 1000), (broker, '2024-01-01', 1000, 1000)])
    data = _fire(client, annual_return_pct=10, cash_return_pct=0, inflation_pct=0, monthly_contribution=0)
    assert (data['cash'], data['invested']) == (1000, 1000)
    assert data['projection'][11]['amount'] == pytest.approx(1000 + 1100, abs=0.01)
    assert data['blended_real_return_pct'] == pytest.approx(5, abs=0.01)


def test_fire_detects_payroll_contributions_into_accounts_without_transactions(client):
    bank = db.add_account('Bank', 'EUR', 'liquid').id
    pension = db.add_account('Pension', 'EUR', 'pension').id
    today = _date.today()
    year_ago = today - relativedelta(months=12)
    # Pension funded straight from payroll: +1200 over the scenario's 7% growth.
    db.upsert_balances([
        (bank, year_ago.isoformat(), 1000, 1000),
        (pension, year_ago.isoformat(), 10000, 10000),
        (pension, today.isoformat(), 10000 * 1.07 + 1200, 10000 * 1.07 + 1200),
    ])
    month = (today.replace(day=1) - relativedelta(months=2)).isoformat()
    _tx(bank, month, 2400, 'Income')
    _tx(bank, month, -1200, 'Groceries')
    _tx(bank, month, 120, 'Dividends')
    _tx(bank, month, -600, 'Transfer')  # moved to an account without transactions
    savings = _fire(client, annual_return_pct=7)['detected_savings']
    assert savings['months'] == 2  # averaged from the first month with transactions
    assert savings['from_transactions'] == pytest.approx((2400 - 1200) / 2)  # dividends are return, not savings
    assert savings['to_untracked_accounts'] == pytest.approx(-600 / 2)
    pension_row = next(u for u in savings['untracked_accounts'] if u['account'] == 'Pension')
    assert pension_row['monthly'] == pytest.approx(100, rel=0.02)
    assert savings['total'] == pytest.approx(600 - 300 + pension_row['monthly'], abs=0.01)


def test_detected_return_ignores_unfunded_history_and_untracked_accounts(client):
    from backend.services.analytics import account_returns_data
    broker = db.add_account('Broker', 'EUR', 'stocks').id
    espp = db.add_account('ESPP', 'EUR', 'stocks').id
    # Broker: balance history starts before the transaction history; the
    # early growth is a deposit we can't see and must not count as return.
    db.upsert_balances([
        (broker, '2023-01-01', 1000, 1000),
        (broker, '2024-01-01', 10000, 10000),
        (broker, '2025-01-01', 11000, 11000),
        (espp, '2024-01-01', 1000, 1000),
        (espp, '2025-01-01', 5000, 5000),
    ])
    _tx(broker, '2024-01-01', 9000, 'Transfer')
    result = account_returns_data(db.container(), db.container().balances.rows(), db.container().transactions.rows())
    assert [a['account'] for a in result['accounts']] == ['Broker']
    assert result['accounts'][0]['annual_return_pct'] == pytest.approx(10, abs=0.1)
    assert result['excluded'] == [{'account': 'ESPP', 'account_type': 'stocks', 'reason': 'no_transactions'}]


def test_detected_return_skips_periods_under_a_year(client):
    from backend.services.analytics import account_returns_data
    broker = db.add_account('Broker', 'EUR', 'stocks').id
    db.upsert_balances([(broker, '2025-01-01', 1000, 1000), (broker, '2025-02-01', 1030, 1030)])
    _tx(broker, '2025-01-01', 1000, 'Transfer')
    result = account_returns_data(db.container(), db.container().balances.rows(), db.container().transactions.rows())
    assert result['accounts'] == []
    assert result['excluded'][0]['reason'] == 'short_history'
