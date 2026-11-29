"""Time every GET endpoint of the API against a (synthetic) database.

    DEMO_TODAY=2026-11-15 DB_PATH=/tmp/large.db .venv/bin/python scripts/seed_demo_db.py --size large
    DB_PATH=/tmp/large.db .venv/bin/python scripts/bench_api.py [--runs 20] [--json out.json]

Runs in-process through FastAPI's TestClient (no server, no port), so it
measures the backend's own work: routing, SQL, aggregation and JSON encoding.
The LLM call behind /api/assistant/insights is replaced by an immediate
failure, so nothing leaves the machine and the fallback insights are timed.
Prints the median of N runs per endpoint, in milliseconds.
"""
from __future__ import annotations

import argparse
import json
import os
import statistics
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))


def _no_llm(*_args, **_kwargs):
    raise RuntimeError("LLM disabled in benchmarks")


def endpoints(client) -> list[str]:
    """Every GET route with realistic parameters filled in from the data."""
    trips = client.get("/api/movements/trips").json()
    world = client.get("/api/movements/map", params={"zoom": 1.5}).json()
    city = client.get("/api/movements/map", params={"level": "city"}).json()
    status = client.get("/api/movements/status").json()
    last = status.get("last") or "2026-01-31"
    first_of_month = last[:8] + "01"
    out = [
        "/api/accounts", "/api/accounts?active_only=true", "/api/accounts/fx-rates",
        "/api/balances",
        "/api/transactions", "/api/transactions/monthly-spend", "/api/transactions/avg-income",
        "/api/categories", "/api/categories/rules",
        "/api/import/adapters",
        "/api/settings",
        "/api/analytics/account-returns", "/api/analytics/forecast",
        "/api/assistant/insights", "/api/assistant/cleanup", "/api/assistant/keyword-rule-suggestions",
        "/api/assistant/budget-risks", "/api/assistant/review",
        "/api/bbva/link-status", "/api/revolut/link-status",
        "/api/sync/status",
        "/api/budgets", "/api/budgets/history", "/api/budgets/suggest",
        "/api/stock-positions",
        "/api/usage/summary", "/api/usage/summary.md",
        "/api/movements/status", "/api/movements/highlights", "/api/movements/trips",
        "/api/movements/geo/cities?q=Mil", "/api/movements/geo/countries",
        "/api/movements/map?zoom=1.5", "/api/movements/map?level=city", "/api/movements/map?level=place",
        f"/api/movements/routes?from={first_of_month}&to={last}",
        "/api/movements/places", "/api/movements/trip-flags", "/api/movements/trip-flags/suggestions",
        "/api/movements/homes", "/api/movements/fuel", "/api/movements/fuel/prices",
    ]
    if trips:
        out.append(f"/api/movements/trips/{trips[-1]['start_date']}/{trips[-1]['end_date']}")
    if world.get("bubbles"):
        out.append(f"/api/movements/detail?key={world['bubbles'][0]['key']}")
    if city.get("arcs"):
        out.append(f"/api/movements/arc?key={city['arcs'][0]['key']}")
    return out


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--runs", type=int, default=20)
    parser.add_argument("--json", help="also write {endpoint: median_ms} here")
    args = parser.parse_args()
    path = os.environ.get("DB_PATH")
    if not path or not Path(path).exists() or Path(path).resolve() == (ROOT / "finances.db").resolve():
        sys.exit("Set DB_PATH to an existing synthetic database (never finances.db).")

    import litellm
    litellm.completion = _no_llm
    from fastapi.testclient import TestClient

    from backend.main import app

    client = TestClient(app)   # no `with`: startup (scheduler thread) is not run
    results: dict[str, float] = {}
    for url in endpoints(client):
        r = client.get(url)
        if r.status_code >= 400:
            print(f"{r.status_code:>4}            {url}")
            continue
        times = []
        for _ in range(args.runs):
            t0 = time.perf_counter()
            client.get(url)
            times.append((time.perf_counter() - t0) * 1000)
        results[url] = round(statistics.median(times), 1)
        print(f"{results[url]:>9.1f} ms   {url}")
    print(f"{sum(results.values()):>9.1f} ms   TOTAL (sum of medians, {len(results)} endpoints)")
    if args.json:
        Path(args.json).write_text(json.dumps(results, indent=2))


if __name__ == "__main__":
    main()
