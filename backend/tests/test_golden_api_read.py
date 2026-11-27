"""Golden snapshots of every read endpoint on the synthetic demo DB.

The demo DB is scripts/seed_demo_db.py with "today" frozen at 2026-11-15
(invented accounts, merchants and public city centres only). These snapshots
are the contract the backend refactor must not break: same status, same body.
"""
import hashlib
import json
import sqlite3

import pytest

from conftest import sort_review_ties

DEMO_GETS = {
    # finance
    "accounts": "/api/accounts",
    "accounts_active": "/api/accounts?active_only=true",
    "fx_rates": "/api/accounts/fx-rates",
    "balances": "/api/balances",
    "transactions": "/api/transactions",
    "transactions_account": "/api/transactions?account_id=1",
    "transactions_range": "/api/transactions?start=2026-09-01&end=2026-09-30",
    "transactions_account_range": "/api/transactions?account_id=3&start=2026-10-01&end=2026-11-15",
    "transactions_empty": "/api/transactions?start=2030-01-01",
    "monthly_spend": "/api/transactions/monthly-spend",
    "monthly_spend_3": "/api/transactions/monthly-spend?months=3",
    "monthly_spend_120": "/api/transactions/monthly-spend?months=120",
    "monthly_spend_invalid": "/api/transactions/monthly-spend?months=0",
    "avg_income": "/api/transactions/avg-income",
    "categories": "/api/categories",
    "rules": "/api/categories/rules",
    "import_adapters": "/api/import/adapters",
    "settings": "/api/settings",
    # analytics
    "account_returns": "/api/analytics/account-returns",
    "forecast": "/api/analytics/forecast",
    "forecast_36": "/api/analytics/forecast?months_ahead=36",
    "forecast_invalid": "/api/analytics/forecast?months_ahead=0",
    # assistant (LLM replaced by a failure → fallback insights)
    "insights": "/api/assistant/insights",
    "cleanup": "/api/assistant/cleanup",
    "cleanup_5": "/api/assistant/cleanup?limit=5",
    "rule_suggestions": "/api/assistant/keyword-rule-suggestions",
    "rule_suggestions_1": "/api/assistant/keyword-rule-suggestions?limit=1",
    "budget_risks": "/api/assistant/budget-risks",
    "budget_risks_oct": "/api/assistant/budget-risks?month=2026-10",
    "review": "/api/assistant/review",
    "review_sep": "/api/assistant/review?month=2026-09",
    "review_bad_month": "/api/assistant/review?month=2026-13",
    # integrations (nothing configured)
    "bbva_link_status": "/api/bbva/link-status",
    "revolut_link_status": "/api/revolut/link-status",
    "sync_status": "/api/sync/status",
    # budgets
    "budgets": "/api/budgets",
    "budgets_history": "/api/budgets/history",
    "budgets_history_12": "/api/budgets/history?months=12",
    "budgets_history_invalid": "/api/budgets/history?months=37",
    "budgets_suggest": "/api/budgets/suggest",
    "stock_positions": "/api/stock-positions",
    # usage
    "usage_summary": "/api/usage/summary",
    "usage_summary_md": "/api/usage/summary.md",
    "usage_summary_invalid": "/api/usage/summary?days=0",
    # movements
    "movements_status": "/api/movements/status",
    "movements_highlights": "/api/movements/highlights",
    "movements_highlights_range": "/api/movements/highlights?from=2026-09-01&to=2026-10-31",
    "movements_trips": "/api/movements/trips",
    "movements_trips_range": "/api/movements/trips?from=2026-10-01&to=2026-10-31",
    "movements_trip_berlin": "/api/movements/trips/2026-10-24/2026-10-24",
    "movements_trip_lisbon": "/api/movements/trips/2026-09-26/2026-09-26",
    "movements_trip_none": "/api/movements/trips/2026-07-01/2026-07-02",
    "movements_trip_invalid": "/api/movements/trips/2026-07-02/2026-07-01",
    "movements_cities": "/api/movements/geo/cities?q=Ber",
    "movements_cities_short": "/api/movements/geo/cities?q=B",
    "movements_map_world": "/api/movements/map?zoom=1.5",
    "movements_map_region": "/api/movements/map?zoom=4",
    "movements_map_city": "/api/movements/map?zoom=7",
    "movements_map_place": "/api/movements/map?zoom=12",
    "movements_map_city_bbox": "/api/movements/map?level=city&bbox=8,44,11,46.5",
    "movements_map_city_antimeridian": "/api/movements/map?level=city&bbox=170,-10,-170,10",
    "movements_map_modes": "/api/movements/map?level=city&modes=FLYING",
    "movements_map_category": "/api/movements/map?level=city&category=Food",
    "movements_map_range": "/api/movements/map?level=country&from=2026-09-01&to=2026-09-30",
    "movements_map_layers_none": "/api/movements/map?level=city&layers=",
    "movements_map_bad_level": "/api/movements/map?level=street",
    "movements_map_bad_bbox": "/api/movements/map?level=city&bbox=1,2,3",
    "movements_map_bbox_range": "/api/movements/map?level=city&bbox=1,95,3,96",
    "movements_detail_country": "/api/movements/detail?key=country:IT",
    "movements_detail_region": "/api/movements/detail?key=region:IT|Lombardy",
    "movements_detail_city": "/api/movements/detail?key=city:IT|Lombardy|Milan",
    "movements_detail_place": "/api/movements/detail?key=place:45.460,9.190",
    "movements_detail_missing": "/api/movements/detail?key=city:XX|Nowhere|None",
    "movements_detail_invalid": "/api/movements/detail?key=bogus:1",
    "movements_detail_category": "/api/movements/detail?key=city:IT|Lombardy|Milan&category=Groceries",
    "movements_arc": "/api/movements/arc?key=city:IT|Lombardy|Bergamo~city:IT|Lombardy|Milan",
    "movements_arc_invalid": "/api/movements/arc?key=nope",
    "movements_routes": "/api/movements/routes?from=2026-10-15&to=2026-11-14",
    "movements_routes_limited": "/api/movements/routes?from=2026-01-01&to=2026-11-14",
    "movements_routes_modes": "/api/movements/routes?from=2026-10-15&to=2026-11-14&modes=IN_BUS",
    "movements_places": "/api/movements/places",
    "movements_trip_flags": "/api/movements/trip-flags",
    "movements_trip_flag_suggestions": "/api/movements/trip-flags/suggestions",
    "movements_homes": "/api/movements/homes",
    "movements_fuel": "/api/movements/fuel",
    "movements_fuel_all": "/api/movements/fuel?exclude_flags=false",
    "movements_fuel_2026": "/api/movements/fuel?year=2026",
    "movements_fuel_prices": "/api/movements/fuel/prices",
}


@pytest.fixture
def no_llm(monkeypatch):
    import litellm

    def fail(**_kwargs):
        raise RuntimeError("no network in tests")
    monkeypatch.setattr(litellm, "completion", fail)


@pytest.mark.parametrize("name", sorted(DEMO_GETS))
def test_demo_get(api, snapshot, no_llm, name):
    normalise = sort_review_ties if name.startswith("review") else None
    snapshot.response(name, api.get(DEMO_GETS[name]), normalise=normalise)


def test_country_borders_geojson(api, snapshot):
    # Several MB of public Natural Earth borders: pin a digest, not the file.
    r = api.get("/api/movements/geo/countries")
    body = r.json()
    digest = hashlib.sha256(json.dumps(body, sort_keys=True).encode()).hexdigest()
    snapshot.check("movements_countries", {"status": r.status_code, "features": len(body["features"]), "sha256": digest})


def test_empty_database(client, tmp_db, frozen, snapshot, no_llm):
    """Fresh DB (defaults only): the empty-state responses and their 422s."""
    out = {}
    for url in ["/api/accounts", "/api/balances", "/api/transactions", "/api/transactions/monthly-spend",
                "/api/transactions/avg-income", "/api/analytics/account-returns", "/api/analytics/forecast",
                "/api/assistant/insights", "/api/assistant/cleanup", "/api/assistant/review",
                "/api/assistant/budget-risks", "/api/assistant/keyword-rule-suggestions", "/api/budgets",
                "/api/budgets/history", "/api/budgets/suggest", "/api/sync/status", "/api/settings",
                "/api/movements/status", "/api/movements/highlights", "/api/movements/trips",
                "/api/movements/map?zoom=1", "/api/movements/fuel", "/api/movements/trip-flags/suggestions",
                "/api/usage/summary", "/api/stock-positions"]:
        r = client.get(url)
        out[url] = {"status": r.status_code, "body": r.json()}
    r = client.post("/api/analytics/fire", json={"target_amount": 100000})
    out["POST /api/analytics/fire"] = {"status": r.status_code, "body": r.json()}
    snapshot.check("empty_database", out)


def _add_investment_history(path: str) -> None:
    """Extra invented history so CAGR / Modified Dietz / savings are exercised:
    broker deposits, trades and dividends, older checking transactions."""
    conn = sqlite3.connect(path)
    broker = conn.execute("SELECT id FROM accounts WHERE name = 'Broker Demo'").fetchone()[0]
    checking = conn.execute("SELECT id FROM accounts WHERE name = 'Conto Demo'").fetchone()[0]
    wallet = conn.execute("SELECT id FROM accounts WHERE name = 'Wallet Demo'").fetchone()[0]
    rows = [
        (broker, "2024-12-01", "DEPOSITO DEMO", 1000.0, 1000.0, "Transfer", "Deposits/Withdrawals"),
        (broker, "2025-03-03", "ACQUISTO TITOLO DEMO", -800.0, -800.0, "Trade", None),
        (broker, "2025-06-02", "DEPOSITO DEMO", 500.0, 500.0, "Transfer", "Deposits/Withdrawals"),
        (broker, "2025-07-15", "Cash Dividend DEMO", 42.5, 42.5, "Dividends", None),
        (broker, "2026-02-02", "PRELIEVO DEMO", -300.0, -300.0, "Transfer", "Deposits/Withdrawals"),
        (broker, "2026-05-15", "Cash Dividend DEMO", 51.0, 51.0, "Dividends", None),
        (checking, "2024-12-10", "STIPENDIO AZIENDA DEMO", 2600.0, 2600.0, "Income", None),
        (checking, "2025-02-11", "SUPERMERCATO ESEMPIO X", -61.3, -61.3, "Groceries", None),
        (checking, "2025-05-20", "GIROCONTO DEMO", -200.0, -200.0, "Transfer", None),
        (wallet, "2025-01-05", "DEPOSITO WALLET DEMO", 100.0, 92.0, "Transfer", None),
        (wallet, "2026-03-05", "ACQUISTO WALLET DEMO", -50.0, None, "Shopping", None),
    ]
    conn.executemany("INSERT INTO transactions (account_id, date, description, amount, amount_base, category, reference) "
                     "VALUES (?,?,?,?,?,?,?)", rows)
    conn.commit()
    conn.close()


def test_analytics_with_investment_history(api, demo_db, snapshot, no_llm):
    _add_investment_history(demo_db)
    out = {
        "account_returns": api.get("/api/analytics/account-returns").json(),
        "forecast": api.get("/api/analytics/forecast?months_ahead=6").json(),
        "insights": api.get("/api/assistant/insights").json(),
        "monthly_spend": api.get("/api/transactions/monthly-spend?months=24").json(),
        "avg_income": api.get("/api/transactions/avg-income").json(),
        "transactions_wallet": api.get("/api/transactions?account_id=5").json(),
    }
    for name, params in {
        "default": {"target_amount": 500000},
        "reached": {"target_amount": 1000},
        "contribution": {"target_amount": 750000, "monthly_contribution": 1500, "monthly_expenses": 2000},
        "rates": {"target_amount": 300000, "annual_return_pct": 5, "cash_return_pct": 0.5,
                  "inflation_pct": 3, "withdrawal_rate_pct": 3.5},
        "never": {"target_amount": 1e12, "monthly_contribution": 0, "annual_return_pct": -5},
        "zero_withdrawal": {"target_amount": 1000, "withdrawal_rate_pct": 0},
        "bad_rate": {"target_amount": 1000, "inflation_pct": -100},
        "missing_target": {},
    }.items():
        r = api.post("/api/analytics/fire", json=params)
        out[f"fire_{name}"] = {"status": r.status_code, "body": r.json()}
    snapshot.check("analytics_investment_history", out)
