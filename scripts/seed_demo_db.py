"""Build a throwaway demo database filled with invented data.

Use it for UI reviews, screenshots and browser testing so the real finances.db
is never read or written:

    DB_PATH=/tmp/fuoco-demo.db .venv/bin/python scripts/seed_demo_db.py
    DB_PATH=/tmp/fuoco-demo.db .venv/bin/uvicorn backend.main:app --port 8010 --app-dir .

`--size large` adds ~50k transactions, 5 years of daily balances and ~20k
movement segments, for benchmarks (scripts/bench_api.py). DEMO_TODAY pins
"today" so the same seed always produces the same database.

Every name, amount and coordinate below is made up. Coordinates are rounded
public city centres, like the ones in backend/tests/test_movements.py.
"""
from __future__ import annotations

import argparse
import io
import json
import os
import random
import sys
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from backend import database as db  # noqa: E402
from backend.config import Settings  # noqa: E402
from backend.container import Container  # noqa: E402

TODAY = date.fromisoformat(os.environ.get("DEMO_TODAY", date.today().isoformat()))
rng = random.Random(42)

ACCOUNTS = [
    # name, currency, type, start balance, monthly drift, days since last balance
    ("Conto Demo", "EUR", "liquid", 4200, 120, 3),
    ("Risparmio Demo", "EUR", "liquid", 9000, 250, 40),
    ("Carta Demo", "EUR", "credit_card", -350, 0, 6),
    ("Broker Demo", "EUR", "stocks", 15000, 380, 8),
    ("Wallet Demo", "USD", "crypto", 1800, 60, 61),
    ("Pensione Demo", "EUR", "pension", 6000, 140, 95),
]

MERCHANTS = {
    "Groceries": [("SUPERMERCATO ESEMPIO", 25, 90), ("MERCATO RIONALE", 8, 30)],
    "Food": [("TRATTORIA FINTA", 18, 55), ("BAR DEMO", 2, 8)],
    "Transport": [("CARBURANTE ESEMPIO", 40, 75), ("METRO DEMO", 2, 2)],
    "Bills": [("LUCE E GAS DEMO", 60, 110), ("TELEFONO DEMO", 15, 15)],
    "Housing": [("AFFITTO DEMO", 850, 850)],
    "Shopping": [("NEGOZIO ESEMPIO", 20, 140)],
    "Entertainment": [("CINEMA DEMO", 9, 24), ("STREAMING DEMO", 12, 12)],
    "Health": [("FARMACIA DEMO", 6, 40)],
    "Sport": [("PALESTRA DEMO", 45, 45)],
    "Travel": [("TRENO DEMO", 30, 120)],
}
BUDGETS = {"Groceries": 380, "Food": 220, "Shopping": 150, "Entertainment": 60, "Transport": 160}

# Rounded public city centres (lat, lon) — invented trips between them.
CITIES = {"Milano": (45.46, 9.19), "Bergamo": (45.70, 9.67), "Torino": (45.07, 7.69),
          "Roma": (41.90, 12.50), "Lisbona": (38.72, -9.14), "Berlino": (52.52, 13.40)}


def months_back(n: int) -> list[date]:
    out, d = [], TODAY.replace(day=1)
    for _ in range(n):
        out.append(d)
        d = (d - timedelta(days=1)).replace(day=1)
    return sorted(out)


def seed_finance(conn) -> None:
    conn.execute("INSERT OR REPLACE INTO fx_rates (currency, rate_to_base, updated_at) VALUES ('USD', 0.92, ?)", (TODAY.isoformat(),))
    for name, cur, typ, start, drift, stale_days in ACCOUNTS:
        aid = conn.execute("INSERT INTO accounts (name, currency, account_type) VALUES (?,?,?)", (name, cur, typ)).lastrowid
        amount, last = start, TODAY - timedelta(days=stale_days)
        for m in months_back(24):
            day = min(m.replace(day=15), last)
            if day > last or (m.year, m.month) > (last.year, last.month):
                continue
            amount += drift + rng.uniform(-0.6, 0.8) * abs(drift or 80)
            rate = 0.92 if cur == "USD" else 1
            conn.execute("INSERT OR IGNORE INTO balances (account_id, date, amount_native, amount_base) VALUES (?,?,?,?)",
                         (aid, day.isoformat(), round(amount, 2), round(amount * rate, 2)))
        conn.execute("INSERT OR IGNORE INTO balances (account_id, date, amount_native, amount_base) VALUES (?,?,?,?)",
                     (aid, last.isoformat(), round(amount, 2), round(amount * (0.92 if cur == "USD" else 1), 2)))

    checking = conn.execute("SELECT id FROM accounts WHERE name='Conto Demo'").fetchone()[0]
    card = conn.execute("SELECT id FROM accounts WHERE name='Carta Demo'").fetchone()[0]
    rows = []
    for m in months_back(13):
        rows.append((checking, m.replace(day=27), "STIPENDIO AZIENDA DEMO", 2650.0, "Income"))
        rows.append((checking, m.replace(day=2), "AFFITTO DEMO", -850.0, "Housing"))
        rows.append((checking, m.replace(day=5), "BONIFICO BROKER DEMO", -400.0, "Investment"))
        for cat, merchants in MERCHANTS.items():
            if cat == "Housing":
                continue
            for desc, lo, hi in merchants:
                for i in range(rng.randint(1, 5) if lo < 30 else 1):
                    d = m + timedelta(days=rng.randint(0, 27))
                    rows.append((card if cat in ("Shopping", "Food") else checking, d, f"{desc} {i + 1}", -round(rng.uniform(lo, hi), 2), cat))
        rows.append((checking, m.replace(day=9), "PAGAMENTO SENZA CATEGORIA", -round(rng.uniform(10, 60), 2), None))
    for aid, d, desc, amt, cat in rows:
        if d > TODAY:
            continue
        conn.execute("INSERT OR IGNORE INTO transactions (account_id, date, description, amount, amount_base, category) VALUES (?,?,?,?,?,?)",
                     (aid, d.isoformat(), desc, amt, amt, cat))
    start = months_back(6)[0].strftime("%Y-%m")
    for cat, amt in BUDGETS.items():
        conn.execute("INSERT OR IGNORE INTO budgets (category_name, monthly_amount, rollover, start_month) VALUES (?,?,?,?)",
                     (cat, amt, int(cat == "Shopping"), start))
    conn.execute("INSERT OR IGNORE INTO keyword_rules (keyword, category_name, match_field, priority) VALUES ('SUPERMERCATO','Groceries','any',10)")


def _ll(p):
    return f"{p[0]}°, {p[1]}°"


def seed_movements() -> dict:
    from backend.services.movements import importer
    segs = []
    home = CITIES["Milano"]
    d = TODAY - timedelta(days=150)
    trips = {20: "Bergamo", 45: "Torino", 70: "Roma", 100: "Lisbona", 128: "Berlino"}
    for i in range(150):
        day = d + timedelta(days=i)
        iso = day.isoformat()
        dest = trips.get(i)
        if dest:
            mode = "FLYING" if dest in ("Lisbona", "Berlino", "Roma") else "IN_PASSENGER_VEHICLE"
            km = {"Bergamo": 52, "Torino": 140, "Roma": 480, "Lisbona": 1680, "Berlino": 840}[dest]
            segs.append({"startTime": f"{iso}T08:00:00.000+01:00", "endTime": f"{iso}T10:00:00.000+01:00",
                         "activity": {"start": {"latLng": _ll(home)}, "end": {"latLng": _ll(CITIES[dest])},
                                      "distanceMeters": km * 1000, "topCandidate": {"type": mode, "probability": 0.9}}})
            segs.append({"startTime": f"{iso}T10:30:00.000+01:00", "endTime": f"{iso}T22:00:00.000+01:00",
                         "visit": {"hierarchyLevel": 0, "probability": 0.9, "topCandidate": {
                             "placeId": "demo", "semanticType": "UNKNOWN", "probability": 0.9,
                             "placeLocation": {"latLng": _ll(CITIES[dest])}}}})
            continue
        segs.append({"startTime": f"{iso}T00:00:00.000+01:00", "endTime": f"{iso}T08:00:00.000+01:00",
                     "visit": {"hierarchyLevel": 0, "probability": 0.9, "topCandidate": {
                         "placeId": "demo", "semanticType": "HOME", "probability": 0.9, "placeLocation": {"latLng": _ll(home)}}}})
        if day.weekday() < 5:
            segs.append({"startTime": f"{iso}T08:30:00.000+01:00", "endTime": f"{iso}T08:50:00.000+01:00",
                         "activity": {"start": {"latLng": _ll(home)}, "end": {"latLng": _ll((45.48, 9.21))},
                                      "distanceMeters": 3200, "topCandidate": {"type": "IN_BUS", "probability": 0.9}}})
    payload = {"semanticSegments": segs}
    return importer.import_timeline(db.container(), io.StringIO(json.dumps(payload)))


LARGE_MERCHANTS = [(cat, desc, lo, hi) for cat, ms in MERCHANTS.items() for desc, lo, hi in ms if cat != "Housing"]


def seed_large_finance(conn, n_transactions: int = 50_000, years: int = 5) -> None:
    """Bulk invented history: daily balances for every account over `years`,
    and `n_transactions` card/bank movements spread over the same period."""
    big = random.Random(7)
    start = TODAY - timedelta(days=365 * years)
    accounts = conn.execute("SELECT id, currency FROM accounts ORDER BY id").fetchall()
    balance_rows = []
    for aid, cur in accounts:
        amount = big.uniform(1000, 20000)
        rate = 0.92 if cur == "USD" else 1
        for i in range(365 * years):
            amount += big.uniform(-40, 55)
            d = start + timedelta(days=i)
            balance_rows.append((aid, d.isoformat(), round(amount, 2), round(amount * rate, 2)))
    conn.executemany("INSERT OR IGNORE INTO balances (account_id, date, amount_native, amount_base) VALUES (?,?,?,?)",
                     balance_rows)
    ids = [a[0] for a in accounts]
    tx_rows = []
    for i in range(n_transactions):
        cat, desc, lo, hi = big.choice(LARGE_MERCHANTS)
        d = start + timedelta(days=big.randint(0, 365 * years - 1))
        amt = -round(big.uniform(lo, hi), 2)
        if i % 25 == 0:
            cat, desc, amt = "Income", "ENTRATA DEMO", round(big.uniform(200, 3000), 2)
        if i % 97 == 0:
            cat = None
        tx_rows.append((big.choice(ids), d.isoformat(), f"{desc} L{i}", amt, amt, cat))
    conn.executemany("INSERT OR IGNORE INTO transactions (account_id, date, description, amount, amount_base, category) "
                     "VALUES (?,?,?,?,?,?)", tx_rows)


def seed_large_movements(n_segments: int = 20_000, years: int = 5) -> dict:
    from backend.services.movements import importer
    big = random.Random(11)
    names = list(CITIES)
    start = TODAY - timedelta(days=365 * years)
    per_day = -(-n_segments // (365 * years))
    segs = []
    for i in range(365 * years):
        iso = (start + timedelta(days=i)).isoformat()
        here = CITIES[names[(i // 9) % len(names)]]
        segs.append({"startTime": f"{iso}T00:00:00.000+01:00", "endTime": f"{iso}T07:00:00.000+01:00",
                     "visit": {"hierarchyLevel": 0, "probability": 0.9, "topCandidate": {
                         "placeId": "demo", "semanticType": "HOME", "probability": 0.9, "placeLocation": {"latLng": _ll(here)}}}})
        for j in range(per_day):
            a = (round(here[0] + big.uniform(-0.05, 0.05), 4), round(here[1] + big.uniform(-0.05, 0.05), 4))
            b = (round(here[0] + big.uniform(-0.05, 0.05), 4), round(here[1] + big.uniform(-0.05, 0.05), 4))
            mode = big.choice(["WALKING", "IN_BUS", "IN_PASSENGER_VEHICLE", "CYCLING"])
            segs.append({"startTime": f"{iso}T{7 + j % 16:02d}:00:00.000+01:00",
                         "endTime": f"{iso}T{7 + j % 16:02d}:45:00.000+01:00",
                         "activity": {"start": {"latLng": _ll(a)}, "end": {"latLng": _ll(b)},
                                      "distanceMeters": big.randint(300, 9000),
                                      "topCandidate": {"type": mode, "probability": 0.9}}})
    return importer.import_timeline(db.container(), io.StringIO(json.dumps({"semanticSegments": segs})))


def build(path: str, size: str = "small") -> None:
    """Create and fill a demo database at `path` (must not exist yet)."""
    db.configure(Container(Settings(db_path=path)))
    db.init_db()
    with db.get_connection() as conn:
        conn.execute("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('auto_sync_enabled', 'false')")
        seed_finance(conn)
        if size == "large":
            seed_large_finance(conn)
    print("movements:", seed_movements())
    if size == "large":
        print("large movements:", seed_large_movements())


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--size", choices=["small", "large"], default="small")
    args = parser.parse_args()
    path = os.environ.get("DB_PATH")
    if not path or Path(path).resolve() == (ROOT / "finances.db").resolve():
        sys.exit("Set DB_PATH to a throwaway file (never finances.db).")
    if Path(path).exists():
        sys.exit(f"{path} already exists — delete it first or pick another path.")
    build(path, args.size)
    print(f"demo database ready at {path}")


if __name__ == "__main__":
    main()
