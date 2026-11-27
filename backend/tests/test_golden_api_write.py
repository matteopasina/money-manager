"""Golden snapshots of every mutating endpoint, each followed by the GETs that
show its effect. Invented data only; time frozen at 2026-11-15."""
import io
import json

import pytest


class Flow:
    """Records (request, status, body) for a sequence of calls on one DB."""

    def __init__(self, api):
        self.api = api
        self.steps: list[dict] = []

    def __call__(self, method: str, url: str, **kwargs):
        r = self.api.request(method, url, **kwargs)
        ctype = r.headers.get("content-type", "")
        body = r.json() if ctype.startswith("application/json") else r.text
        label = f"{method} {url}"
        if "json" in kwargs:
            label += " " + json.dumps(kwargs["json"], sort_keys=True)
        if "params" in kwargs:
            label += " " + json.dumps(kwargs["params"], sort_keys=True)
        self.steps.append({"request": label, "status": r.status_code, "body": body})
        return r


@pytest.fixture
def flow(api):
    return Flow(api)


def test_accounts_and_fx(flow, snapshot):
    flow("POST", "/api/accounts", json={"name": "Nuovo Demo", "currency": "chf", "account_type": "liquid"})
    flow("POST", "/api/accounts", json={"name": "Nuovo Demo"})
    flow("POST", "/api/accounts", json={"name": "   "})
    flow("POST", "/api/accounts", json={"name": "Altro Demo", "currency": " "})
    flow("POST", "/api/accounts", json={})
    flow("PATCH", "/api/accounts/7", json={"name": "Rinominato Demo", "active": False})
    flow("PATCH", "/api/accounts/7", json={"currency": "eur", "account_type": None})
    flow("PATCH", "/api/accounts/999", json={"name": "X"})
    flow("GET", "/api/accounts")
    flow("GET", "/api/accounts?active_only=true")
    flow("PUT", "/api/accounts/fx-rates/chf", json={"rate": 1.07})
    flow("PUT", "/api/accounts/fx-rates/USD", json={"rate": 0.95})
    flow("PUT", "/api/accounts/fx-rates/GBP", json={"rate": 0})
    flow("PUT", "/api/accounts/fx-rates/GBP", json={"rate": -1})
    flow("GET", "/api/accounts/fx-rates")
    snapshot.check("accounts_and_fx", flow.steps)


def test_balances(flow, snapshot):
    flow("POST", "/api/balances", json={"account_id": 1, "date": "2026-11-15", "amount_native": 5000.5, "amount_base": 5000.5})
    flow("POST", "/api/balances", json={"account_id": 1, "date": "2026-11-15", "amount_native": 5100, "amount_base": 5100})
    flow("POST", "/api/balances/batch", json=[
        {"account_id": 2, "date": "2026-11-01", "amount_native": 1, "amount_base": 1},
        {"account_id": 5, "date": "2026-11-01", "amount_native": 100, "amount_base": 92},
    ])
    flow("POST", "/api/balances/batch", json=[])
    flow("POST", "/api/balances", json={"account_id": 1, "date": "2026-11-15"})
    flow("PUT", "/api/balances/1", json={"amount_native": 1.5, "amount_base": 1.25})
    flow("PUT", "/api/balances/99999", json={"amount_native": 1, "amount_base": 1})
    flow("DELETE", "/api/balances/2")
    flow("DELETE", "/api/balances/99999")
    flow("GET", "/api/balances")
    snapshot.check("balances", flow.steps)


def test_transaction_category(flow, snapshot):
    flow("PATCH", "/api/transactions/1/category", json={"category": "Food"})
    flow("PATCH", "/api/transactions/2/category", json={"category": ""})
    flow("PATCH", "/api/transactions/3/category", json={"category": None})
    flow("PATCH", "/api/transactions/4/category", json={})
    flow("PATCH", "/api/transactions/99999/category", json={"category": "Food"})
    flow("GET", "/api/transactions?start=2025-11-01&end=2025-11-30")
    snapshot.check("transaction_category", flow.steps)


def test_categories_and_rules(flow, snapshot):
    flow("POST", "/api/categories", json={"name": "  Animali  ", "color": "#123456"})
    flow("POST", "/api/categories", json={"name": "Animali"})
    flow("POST", "/api/categories", json={"name": " "})
    flow("PUT", "/api/categories/1", json={"name": "Spesa", "color": "#000000", "is_income": False, "is_transfer": False})
    flow("PUT", "/api/categories/1", json={"name": "Food"})
    flow("PUT", "/api/categories/999", json={"name": "Nessuna"})
    flow("POST", "/api/categories/rules", json={"keyword": " Trattoria ", "category_name": "Food", "match_field": "description", "priority": 5})
    flow("POST", "/api/categories/rules", json={"keyword": "metro", "category_name": "Transport"})
    flow("POST", "/api/categories/rules", json={"keyword": "x", "category_name": "Missing"})
    flow("POST", "/api/categories/rules", json={"keyword": "x", "category_name": "Food", "match_field": "both"})
    flow("PUT", "/api/categories/rules/1", json={"keyword": "SUPERMERCATO", "category_name": "Spesa", "priority": 20})
    flow("PUT", "/api/categories/rules/1", json={"keyword": "x", "category_name": "Missing"})
    flow("GET", "/api/categories/rules")
    flow("POST", "/api/categories/rules/reapply")
    flow("POST", "/api/categories/rules/seed-defaults")
    flow("POST", "/api/categories/rules/seed-defaults")
    flow("DELETE", "/api/categories/rules/2")
    flow("GET", "/api/categories/rules")
    flow("POST", "/api/categories/reset-colors")
    flow("DELETE", "/api/categories/19")
    flow("DELETE", "/api/categories/999")
    flow("GET", "/api/categories")
    flow("GET", "/api/budgets")
    flow("GET", "/api/transactions?start=2026-11-01")
    snapshot.check("categories_and_rules", flow.steps)


def test_settings_secrets_are_write_only(flow, snapshot, demo_db):
    import sqlite3
    flow("GET", "/api/settings")
    flow("PUT", "/api/settings/llm_api_key", json={"value": "test-not-a-real-key"})
    flow("PUT", "/api/settings/binance_api_secret", json={"value": "__secret__"})
    flow("PUT", "/api/settings/ib_token", json={"value": ""})
    flow("PUT", "/api/settings/llm_model", json={"value": "demo/model"})
    flow("PUT", "/api/settings/llm_model", json={})
    flow("GET", "/api/settings")
    flow("PUT", "/api/settings/llm_api_key", json={"value": "__secret__"})
    flow("GET", "/api/settings")
    stored = dict(sqlite3.connect(demo_db).execute("SELECT key, value FROM app_settings").fetchall())
    assert stored["llm_api_key"].startswith("enc:") and "test-not-a-real-key" not in stored["llm_api_key"]
    assert "binance_api_secret" not in stored
    snapshot.check("settings_secrets", flow.steps)


def test_sync_settings_and_run_now_unconfigured(flow, snapshot):
    flow("GET", "/api/sync/status")
    flow("PUT", "/api/sync/settings", json={"enabled": True, "interval_hours": 6})
    flow("PUT", "/api/sync/settings", json={"enabled": True, "interval_hours": 0.5})
    flow("GET", "/api/sync/status")
    flow("POST", "/api/sync/run-now")
    snapshot.check("sync_unconfigured", flow.steps)


def test_budgets(flow, snapshot):
    flow("POST", "/api/budgets", json={"category_name": "Health", "monthly_amount": 40})
    flow("POST", "/api/budgets", json={"category_name": "Health", "monthly_amount": 50})
    flow("POST", "/api/budgets", json={"category_name": "Income", "monthly_amount": 50})
    flow("POST", "/api/budgets", json={"category_name": "Transfer", "monthly_amount": 50})
    flow("POST", "/api/budgets", json={"category_name": "Nope", "monthly_amount": 50})
    flow("POST", "/api/budgets", json={"category_name": "Bills", "monthly_amount": 0})
    flow("POST", "/api/budgets", json={"category_name": "__total__", "monthly_amount": 2500, "rollover": True})
    flow("PUT", "/api/budgets/1", json={"category_name": "Groceries", "monthly_amount": 300, "rollover": True, "active": True})
    flow("PUT", "/api/budgets/1", json={"category_name": "Food", "monthly_amount": 300})
    flow("PUT", "/api/budgets/1", json={"category_name": "Bills", "monthly_amount": 300})
    flow("PUT", "/api/budgets/1", json={"category_name": "Income", "monthly_amount": 300})
    flow("PUT", "/api/budgets/999", json={"category_name": "Bills", "monthly_amount": 300})
    flow("PUT", "/api/budgets/2", json={"category_name": "Food", "monthly_amount": 220, "active": False})
    flow("GET", "/api/budgets")
    flow("GET", "/api/budgets/history?months=3")
    flow("DELETE", "/api/budgets/3")
    flow("DELETE", "/api/budgets/999")
    flow("GET", "/api/budgets")
    flow("GET", "/api/assistant/budget-risks")
    snapshot.check("budgets", flow.steps)


def test_stock_positions(flow, snapshot, fake_web):
    flow("PUT", "/api/stock-positions/999", json={"quantity": 1})
    flow("PUT", "/api/stock-positions/1", json={"quantity": 1})
    flow("PUT", "/api/stock-positions/4", json={"quantity": -1})
    flow("PUT", "/api/stock-positions/4", json={"quantity": 12.5})
    flow("GET", "/api/stock-positions")
    fake_web.add("GET", "https://query1.finance.yahoo.com/v8/finance/chart/MSFT", json={"chart": {"result": [{"meta": {
        "symbol": "MSFT", "currency": "USD", "regularMarketPrice": 400.0, "regularMarketTime": 1794690000}}]}})
    fake_web.add("GET", "https://api.frankfurter.dev/v1/latest", json={"base": "USD", "date": "2026-11-14", "rates": {"EUR": 0.86}})
    flow("POST", "/api/stock-positions/sync")
    flow("GET", "/api/stock-positions")
    flow("GET", "/api/balances")
    fake_web.reset().add("GET", "https://query1.finance.yahoo.com/v8/finance/chart/MSFT", status=500)
    flow("POST", "/api/stock-positions/sync")
    flow("GET", "/api/sync/status")
    snapshot.check("stock_positions", {"steps": flow.steps, "calls": fake_web.calls})


def test_usage_events(flow, snapshot):
    events = [
        {"kind": "page_view", "page": "/budgets?x=1", "ref": "/dashboard", "session": "abcdef12"},
        {"kind": "action", "page": "/budgets", "target": "budgets.create", "session": "abcdef12"},
        {"kind": "action", "page": "/budgets", "target": "amount-12345"},
        {"kind": "page_leave", "page": "/transactions/42", "duration_ms": 5000},
        {"kind": "form_abandon", "page": "/budgets", "target": "budget", "duration_ms": 1200},
        {"kind": "error", "page": "/movements", "target": "map-load", "source": "map", "status": 503},
        {"kind": "env", "page": "/dashboard", "vw": 1287, "vh": 803, "theme": "fuoco/dark"},
        {"kind": "bogus", "page": "/dashboard"},
        "not-an-event",
    ]
    flow("POST", "/api/usage/events", json={"events": events})
    flow("POST", "/api/usage/events", json={"events": [{}] * 101})
    flow("GET", "/api/usage/summary?days=30")
    flow("GET", "/api/usage/summary.md?days=30")
    flow("DELETE", "/api/usage/events")
    flow("PUT", "/api/settings/usage_tracking_enabled", json={"value": "false"})
    flow("POST", "/api/usage/events", json={"events": events[:1]})
    flow("GET", "/api/usage/summary")
    snapshot.check("usage_events", flow.steps)


def _synthetic_timeline() -> bytes:
    """A tiny invented Timeline export (public city centres, made-up times)."""
    def ll(p):
        return f"{p[0]}°, {p[1]}°"
    milano, bergamo = (45.46, 9.19), (45.70, 9.67)
    segments = [
        {"startTime": "2026-11-10T08:00:00.000+01:00", "endTime": "2026-11-10T09:00:00.000+01:00",
         "activity": {"start": {"latLng": ll(milano)}, "end": {"latLng": ll(bergamo)}, "distanceMeters": 52000,
                      "topCandidate": {"type": "IN_PASSENGER_VEHICLE"}}},
        {"startTime": "2026-11-10T09:30:00.000+01:00", "endTime": "2026-11-10T18:00:00.000+01:00",
         "visit": {"hierarchyLevel": 0, "topCandidate": {"semanticType": "WORK", "placeLocation": {"latLng": ll(bergamo)}}}},
        {"startTime": "2026-11-10T10:00:00.000+01:00", "endTime": "2026-11-10T11:00:00.000+01:00",
         "visit": {"hierarchyLevel": 1, "topCandidate": {"placeLocation": {"latLng": ll(bergamo)}}}},
        {"startTime": "2026-11-10T19:00:00.000+01:00", "endTime": "2026-11-10T19:10:00.000+01:00",
         "activity": {"start": {"latLng": ll(bergamo)}, "end": {"latLng": ll(milano)}, "distanceMeters": 9_000_000,
                      "topCandidate": {"type": "IN_PASSENGER_VEHICLE"}}},
        {"startTime": "2026-11-11T08:00:00.000+01:00", "endTime": "2026-11-11T09:00:00.000+01:00",
         "activity": {"start": {}, "end": {}}},
        {"startTime": "bad"},
        {"startTime": "2026-11-11T08:00:00.000+01:00", "endTime": "2026-11-11T09:00:00.000+01:00"},
    ]
    key = "semantic" + "Segments"
    return json.dumps({key: segments}).encode()


def test_movement_writes(flow, snapshot):
    payload = _synthetic_timeline()
    flow("POST", "/api/movements/import", files={"file": ("export.json", io.BytesIO(payload), "application/json")})
    flow("POST", "/api/movements/import", files={"file": ("export.json", io.BytesIO(payload), "application/json")})
    flow("POST", "/api/movements/import", files={"file": ("export.json", io.BytesIO(b'{"other": []}'), "application/json")})
    flow("GET", "/api/movements/status")
    flow("PUT", "/api/movements/places", json={"lat": 45.4601, "lon": 9.1899, "label": " Casa "})
    flow("PUT", "/api/movements/places", json={"lat": 45.46, "lon": 9.19, "label": "Casa Demo"})
    flow("PUT", "/api/movements/places", json={"lat": 45.46, "lon": 9.19, "label": ""})
    flow("PUT", "/api/movements/places", json={"lat": 95, "lon": 9.19, "label": "X"})
    flow("PUT", "/api/movements/places", json={"lat": 45, "lon": 9, "label": "x" * 61})
    flow("GET", "/api/movements/places")
    flow("GET", "/api/movements/map?zoom=12")
    flow("GET", "/api/movements/detail?key=place:45.460,9.190")
    flow("DELETE", "/api/movements/places/1")
    flow("DELETE", "/api/movements/places/1")
    flow("POST", "/api/movements/trip-flags/preview", json={"start_date": "2026-11-10", "end_date": "2026-11-10"})
    flow("POST", "/api/movements/trip-flags/preview", json={"start_date": "2026-11-10", "end_date": "2026-11-01"})
    flow("POST", "/api/movements/trip-flags", json={"start_date": "2026-11-10", "end_date": "2026-11-10", "note": " Noleggio "})
    flow("POST", "/api/movements/trip-flags", json={"start_date": "bad", "end_date": "2026-11-10"})
    flow("PUT", "/api/movements/trip-flags/1", json={"start_date": "2026-11-09", "end_date": "2026-11-10", "note": "Taxi"})
    flow("PUT", "/api/movements/trip-flags/999", json={"start_date": "2026-11-09", "end_date": "2026-11-10"})
    flow("PUT", "/api/movements/trip-flags/1", json={"start_date": "2026-11-11", "end_date": "2026-11-10"})
    flow("GET", "/api/movements/trip-flags")
    flow("GET", "/api/movements/fuel")
    flow("DELETE", "/api/movements/trip-flags/1")
    flow("DELETE", "/api/movements/trip-flags/1")
    flow("POST", "/api/movements/homes", json={"label": "Casa Demo", "lat": 45.46, "lon": 9.19, "radius_km": 25,
                                               "start_date": "2026-01-01"})
    flow("POST", "/api/movements/homes", json={"label": "Seconda Demo", "lat": 41.9, "lon": 12.5,
                                               "start_date": "2026-09-01", "end_date": "2026-08-01"})
    flow("POST", "/api/movements/homes", json={"label": "", "lat": 41.9, "lon": 12.5})
    flow("POST", "/api/movements/homes", json={"label": "X", "lat": 41.9, "lon": 12.5, "radius_km": 0})
    flow("POST", "/api/movements/homes", json={"label": "X", "lat": 41.9, "lon": 12.5, "end_date": "nope"})
    flow("PUT", "/api/movements/homes/1", json={"label": "Casa Demo", "lat": 45.46, "lon": 9.19, "radius_km": 40})
    flow("PUT", "/api/movements/homes/999", json={"label": "Casa Demo", "lat": 45.46, "lon": 9.19})
    flow("PUT", "/api/movements/homes/1", json={"label": "Casa Demo", "lat": 145.46, "lon": 9.19})
    flow("GET", "/api/movements/homes")
    flow("GET", "/api/movements/trips")
    flow("GET", "/api/movements/highlights")
    flow("DELETE", "/api/movements/homes/1")
    flow("DELETE", "/api/movements/homes/1")
    flow("PUT", "/api/movements/fuel/prices/2026-11", json={"eur_per_litre": 1.799})
    flow("PUT", "/api/movements/fuel/prices/2026-13", json={"eur_per_litre": 1.799})
    flow("PUT", "/api/movements/fuel/prices/2026-11", json={"eur_per_litre": 0})
    flow("GET", "/api/movements/fuel/prices")
    flow("GET", "/api/movements/fuel?year=2026")
    square = [[9.0, 45.3], [9.4, 45.3], [9.4, 45.6], [9.0, 45.6], [9.0, 45.3]]
    flow("POST", "/api/movements/selection", json={"polygon": square})
    flow("POST", "/api/movements/selection", json={"polygon": square, "date_from": "2026-11-01", "modes": ["in_bus"],
                                                   "category": "Groceries"})
    flow("POST", "/api/movements/selection", json={"polygon": [[1, 2], [3, 4], [5, 6]]})
    flow("POST", "/api/movements/selection", json={"polygon": [[1, 2, 3], [3, 4], [5, 6], [1, 2]]})
    snapshot.check("movement_writes", flow.steps)


def test_suggested_trip_flags_with_rental_car(flow, snapshot):
    """Car km abroad → a not-my-car suggestion; flagging it removes the suggestion."""
    def ll(p):
        return f"{p[0]}°, {p[1]}°"
    lisbona, porto = (38.72, -9.14), (41.15, -8.61)
    segments = []
    for day in ("2026-09-26", "2026-09-27", "2026-09-29"):
        segments.append({"startTime": f"{day}T09:00:00.000+01:00", "endTime": f"{day}T12:00:00.000+01:00",
                         "activity": {"start": {"latLng": ll(lisbona)}, "end": {"latLng": ll(porto)}, "distanceMeters": 120000,
                                      "topCandidate": {"type": "IN_PASSENGER_VEHICLE"}}})
        segments.append({"startTime": f"{day}T12:30:00.000+01:00", "endTime": f"{day}T23:00:00.000+01:00",
                         "visit": {"hierarchyLevel": 0, "topCandidate": {"placeLocation": {"latLng": ll(porto)}}}})
    key = "semantic" + "Segments"
    data = json.dumps({key: segments}).encode()
    flow("POST", "/api/movements/import", files={"file": ("export.json", io.BytesIO(data), "application/json")})
    flow("GET", "/api/movements/trip-flags/suggestions")
    flow("POST", "/api/movements/trip-flags", json={"start_date": "2026-09-26", "end_date": "2026-09-29"})
    flow("GET", "/api/movements/trip-flags/suggestions")
    flow("GET", "/api/movements/fuel?exclude_flags=true")
    flow("GET", "/api/movements/trips")
    snapshot.check("trip_flag_suggestions", flow.steps)


def test_startup_initialises_db_purges_usage_and_starts_scheduler(tmp_db, frozen, monkeypatch, snapshot):
    """App lifecycle: startup runs init_db + usage purge + scheduler; shutdown stops it."""
    import sqlite3
    from fastapi.testclient import TestClient
    from backend import main
    from backend import database as db
    calls = []
    scheduler = db.container().sync_scheduler
    monkeypatch.setattr(scheduler, "start", lambda: calls.append("init"))
    monkeypatch.setattr(scheduler, "stop", lambda: calls.append("shutdown"))
    conn = sqlite3.connect(tmp_db)
    conn.execute("INSERT INTO ui_events (ts, kind, page) VALUES ('2026-01-01T00:00:00+00:00', 'page_view', '/old')")
    conn.execute("INSERT INTO ui_events (ts, kind, page) VALUES ('2026-11-01T00:00:00+00:00', 'page_view', '/new')")
    conn.commit()
    with TestClient(main.app) as c:
        status = c.get("/api/sync/status").status_code
    pages = [r[0] for r in conn.execute("SELECT page FROM ui_events")]
    snapshot.check("startup", {"calls": calls, "status": status, "remaining_events": pages})
