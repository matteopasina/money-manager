"""Build a throwaway demo database filled with invented data.

Use it for UI reviews, screenshots and browser testing so the real finances.db
is never read or written:

    DB_PATH=/tmp/fuoco-demo.db .venv/bin/python scripts/seed_demo_db.py
    DB_PATH=/tmp/fuoco-demo.db .venv/bin/uvicorn backend.main:app --port 8010 --app-dir .

Every name, amount and coordinate below is made up. Coordinates are rounded
public city centres, like the ones in backend/tests/test_movements.py.
"""
from __future__ import annotations

import io
import json
import os
import random
import sys
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "backend"))

import database as db  # noqa: E402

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
    import movement_import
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
    return movement_import.import_timeline(io.StringIO(json.dumps(payload)))


def main() -> None:
    path = os.environ.get("DB_PATH")
    if not path or Path(path).resolve() == (ROOT / "finances.db").resolve():
        sys.exit("Set DB_PATH to a throwaway file (never finances.db).")
    if Path(path).exists():
        sys.exit(f"{path} already exists — delete it first or pick another path.")
    db.DB_PATH = path
    db.init_db()
    with db.get_connection() as conn:
        conn.execute("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('auto_sync_enabled', 'false')")
        seed_finance(conn)
    print("movements:", seed_movements())
    print(f"demo database ready at {path}")


if __name__ == "__main__":
    main()
