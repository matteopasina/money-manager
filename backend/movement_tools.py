"""Movement ("Spostamenti") domain logic shared by the API, the AI chat and MCP.

Everything here returns *aggregated* data: groups by country / region / city /
~100 m place (or a coordinate grid when the offline geo dataset is missing),
never thousands of raw points. Assistant-facing tool wrappers (bottom of the
file) go one step further and strip coordinates entirely, since the chat sends
tool output to a third-party LLM provider.

Spending is linked to places *per day*: transactions only carry a date, so each
one is assigned to the place where the user spent most of that day
(`movement_days`). It is an estimate, not the shop's location.
"""
from __future__ import annotations

import json
import math
import re
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from typing import Any, Iterable

from backend import database as db
from backend import geo

LEVELS = ("country", "region", "city", "place")
CAR = "IN_PASSENGER_VEHICLE"
LONG_TRIP_MODES = {"FLYING", CAR}
LONG_TRIP_KM = 150.0
LOCAL_TRIP_KM = 20.0
ROUTES_MAX_DAYS = 31
ROUTES_MAX_LINES = 3000
PLACES_MAX = 600
HEAT_MAX = 4000
TX_LIST_MAX = 300
CONSUMPTION_RANGE = (4.0, 9.0)       # plausible l/100 km for a private car
ABROAD_UNRELIABLE_SHARE = 0.2        # >20% of a month's car km abroad → price estimate weak
LEG_MATCH_KM = 150                   # a trip's outbound/return leg must end/start this close to one of its places

# Fuel purchases: Transport transactions whose description matches a fuel
# brand / station keyword, minus bar/café lookalikes at service areas.
FUEL_PATTERN = re.compile(
    r"carburant|gasoliner|gasolinera|stazione di servizio|\beni\b|\bagip\b|repsol|"
    r"(^|\s)e\.\s?s\.|\besso\b|\bq8\b|tamoil",
    re.IGNORECASE,
)
FUEL_EXCLUDE = re.compile(r"\bbar\b|bep'?s|caff[eè]|ristor|autogrill", re.IGNORECASE)
FUEL_CATEGORY = "Transport"

# The day a purchase happened. Banks book card payments days later (BBVA's
# `date` is the posting date, `value_date` the purchase); Revolut does the
# opposite. The earlier of the two, if within 10 days, is the real day.
PURCHASE_DAY_SQL = ("(CASE WHEN t.value_date IS NOT NULL AND t.value_date <> '' AND t.value_date < t.date "
                    "AND julianday(t.date) - julianday(t.value_date) <= 10 THEN t.value_date ELSE t.date END)")

# Not "spending at a place": bank transfers, payment orders and direct debits
# (rent, loans, utilities) — unless filed under Travel (e.g. a share of a trip).
NOT_PLACE_SPENDING = re.compile(
    r"bonifico|ordenes? (de )?pago|transferencia|transfer\b|adeudo|addebito|sepa\b|giroconto|domiciliaci", re.IGNORECASE)
NOT_PLACE_CATEGORIES = {"Housing", "Bills"}
TRAVEL_CATEGORY = "Travel"
# What a trip "costs": spending on the spot. Flights (Travel), shopping and
# anything else bought while away are not counted as trip spending.
TRIP_CATEGORIES = ("Food", "Groceries", "Transport", "Entertainment")


def is_place_spending(description: str, category: str) -> bool:
    if category == TRAVEL_CATEGORY:
        return True
    return category not in NOT_PLACE_CATEGORIES and not NOT_PLACE_SPENDING.search(description or "")


# Grid sizes (degrees) used when a point has no country/region/city.
_GRID = {"country": 5.0, "region": 1.0, "city": 0.1, "place": 0.001}


def is_fuel_purchase(description: str) -> bool:
    return bool(FUEL_PATTERN.search(description or "")) and not FUEL_EXCLUDE.search(description or "")


# ── Filters ────────────────────────────────────────────────────────────────────

@dataclass
class Filters:
    date_from: str | None = None
    date_to: str | None = None
    modes: list[str] = field(default_factory=list)
    category: str | None = None
    bbox: tuple[float, float, float, float] | None = None   # west, south, east, north
    polygon: list[list[float]] | None = None                # [[lon, lat], ...]

    def date_sql(self, column: str) -> tuple[str, list]:
        clauses, params = [], []
        if self.date_from:
            clauses.append(f"{column} >= ?")
            params.append(self.date_from)
        if self.date_to:
            clauses.append(f"{column} <= ?")
            params.append(self.date_to)
        return (" AND ".join(clauses) or "1=1"), params

    def in_area(self, lat: float, lon: float) -> bool:
        if self.bbox:
            w, s, e, n = self.bbox
            if not (s <= lat <= n):
                return False
            if w <= e and not (w <= lon <= e):
                return False
            if w > e and not (lon >= w or lon <= e):   # crosses the antimeridian
                return False
        if self.polygon and not geo.point_in_ring(lon, lat, self.polygon):
            return False
        return True


def level_for_zoom(zoom: float) -> str:
    if zoom < 3.5:
        return "country"
    if zoom < 6:
        return "region"
    if zoom < 9.5:
        return "city"
    return "place"


def parse_bbox(value: str | None) -> tuple[float, float, float, float] | None:
    if not value:
        return None
    try:
        w, s, e, n = (float(x) for x in value.split(","))
    except ValueError:
        raise ValueError("bbox non valido: attesi 4 numeri separati da virgola") from None
    if not (-90 <= s <= n <= 90) or not (-540 <= w <= 540 and -540 <= e <= 540):
        raise ValueError("bbox fuori intervallo")
    wrap = lambda x: ((x + 180) % 360) - 180   # noqa: E731
    if e - w >= 360:
        return None
    return wrap(w), s, wrap(e), n


# ── Grouping keys ──────────────────────────────────────────────────────────────

def _grid_key(level: str, lat: float, lon: float) -> tuple[str, str]:
    size = _GRID[level]
    i, j = math.floor(lat / size), math.floor(lon / size)
    return f"cell:{level}:{i}:{j}", "Zona senza nome"


def group_key(level: str, country: str, region: str, city: str, lat: float, lon: float) -> tuple[str, str]:
    """(key, display name) of the group a point belongs to at `level`."""
    if level == "place":
        return f"place:{round(lat, 3):.3f},{round(lon, 3):.3f}", ""
    if not country:
        return _grid_key(level, lat, lon)
    cname = geo.country_names().get(country, country)
    if level == "country":
        return f"country:{country}", cname
    if level == "region":
        if not region:
            return _grid_key(level, lat, lon)
        return f"region:{country}|{region}", region
    if not city:
        return _grid_key(level, lat, lon)
    return f"city:{country}|{region}|{city}", city


def _key_matches(level: str, key: str, country: str, region: str, city: str, lat: float, lon: float) -> bool:
    return group_key(level, country, region, city, lat, lon)[0] == key


def level_of_key(key: str) -> str:
    kind = key.split(":", 1)[0]
    if kind == "cell":
        return key.split(":")[1]
    if kind not in LEVELS:
        raise ValueError("Chiave di gruppo non valida")
    return kind


# ── Raw loaders (internal: rows never leave this module ungrouped) ────────────

def _visits(f: Filters, conn) -> list:
    where, params = f.date_sql("start_date")
    rows = conn.execute(
        f"SELECT start_date, start_time, end_time, duration_s, lat, lon, semantic_type, country, region, city "
        f"FROM movement_visits WHERE {where}", params).fetchall()
    days = _category_days(f, conn)
    return [r for r in rows if f.in_area(r["lat"], r["lon"]) and (days is None or r["start_date"] in days)]


def _segments(f: Filters, conn, *, area_on: str = "start") -> list:
    where, params = f.date_sql("start_date")
    if f.modes:
        where += f" AND type IN ({','.join('?' * len(f.modes))})"
        params += list(f.modes)
    rows = conn.execute(f"SELECT * FROM movement_segments WHERE {where}", params).fetchall()
    days = _category_days(f, conn)
    out = []
    for r in rows:
        if days is not None and r["start_date"] not in days:
            continue
        if area_on == "start" and not f.in_area(r["start_lat"], r["start_lon"]):
            continue
        if area_on == "either" and not (f.in_area(r["start_lat"], r["start_lon"]) or f.in_area(r["end_lat"], r["end_lon"])):
            continue
        out.append(r)
    return out


def _transfer_categories(conn) -> set[str]:
    return {r[0] for r in conn.execute("SELECT name FROM categories WHERE is_transfer = 1 OR is_income = 1")}


def _expenses(f: Filters, conn, *, ignore_category: bool = False) -> list:
    """Spending in range, dated on the purchase day and joined to that day's
    main place. Transfers, direct debits, rent and bills are left out."""
    where, params = f.date_sql(PURCHASE_DAY_SQL)
    rows = conn.execute(
        f"""SELECT t.id, {PURCHASE_DAY_SQL} AS date, t.date AS booked_date, t.description,
                   COALESCE(t.amount_base, t.amount) AS amount,
                   COALESCE(NULLIF(t.category, ''), 'Uncategorized') AS category, a.name AS account,
                   d.lat, d.lon, d.country, d.region, d.city
            FROM transactions t
            JOIN accounts a ON a.id = t.account_id
            LEFT JOIN movement_days d ON d.date = {PURCHASE_DAY_SQL}
            WHERE {where} AND COALESCE(t.amount_base, t.amount) < 0""", params).fetchall()
    excluded = _transfer_categories(conn)
    out = []
    for r in rows:
        if r["category"] in excluded or not is_place_spending(r["description"], r["category"]):
            continue
        if not ignore_category and f.category and r["category"] != f.category:
            continue
        out.append(r)
    return out


def _category_days(f: Filters, conn) -> set[str] | None:
    """With a category filter, the globe only shows days with that spending."""
    if not f.category:
        return None
    where, params = f.date_sql(PURCHASE_DAY_SQL)
    return {r[0] for r in conn.execute(
        f"SELECT DISTINCT {PURCHASE_DAY_SQL} FROM transactions t WHERE {where} "
        f"AND COALESCE(NULLIF(t.category, ''), 'Uncategorized') = ? AND COALESCE(t.amount_base, t.amount) < 0",
        params + [f.category])}


def _category_colors(conn) -> dict[str, str]:
    return {r["name"]: r["color"] for r in conn.execute("SELECT name, color FROM categories")}


# ── Aggregation ────────────────────────────────────────────────────────────────

class _Acc:
    __slots__ = ("key", "name", "country", "visits", "seconds", "wlat", "wlon", "w", "first", "last", "km", "spend", "spend_by_cat", "days")

    def __init__(self, key: str, name: str, country: str):
        self.key, self.name, self.country = key, name, country
        self.visits = 0
        self.seconds = 0.0
        self.wlat = self.wlon = self.w = 0.0
        self.first: str | None = None
        self.last: str | None = None
        self.km: dict[str, float] = defaultdict(float)
        self.spend = 0.0
        self.spend_by_cat: dict[str, float] = defaultdict(float)
        self.days: set[str] = set()

    def point(self, lat: float, lon: float, weight: float) -> None:
        weight = max(weight, 1.0)
        self.wlat += lat * weight
        self.wlon += lon * weight
        self.w += weight

    def date(self, d: str) -> None:
        self.first = d if self.first is None or d < self.first else self.first
        self.last = d if self.last is None or d > self.last else self.last

    def payload(self) -> dict[str, Any]:
        return {
            "key": self.key, "name": self.name, "country": self.country,
            "lat": round(self.wlat / self.w, 5) if self.w else None,
            "lon": round(self.wlon / self.w, 5) if self.w else None,
            "visits": self.visits, "seconds": int(self.seconds),
            "km_by_mode": {m: round(v, 1) for m, v in sorted(self.km.items(), key=lambda kv: -kv[1])},
            "km": round(sum(self.km.values()), 1),
            "spend": round(self.spend, 2),
            "spend_by_category": {c: round(v, 2) for c, v in sorted(self.spend_by_cat.items(), key=lambda kv: -kv[1])},
            "first": self.first, "last": self.last,
        }


def _groups(level: str, f: Filters, conn, *, with_spend: bool) -> dict[str, _Acc]:
    groups: dict[str, _Acc] = {}

    def acc(country, region, city, lat, lon) -> _Acc:
        key, name = group_key(level, country, region, city, lat, lon)
        g = groups.get(key)
        if g is None:
            g = groups[key] = _Acc(key, name, country)
        return g

    for v in _visits(f, conn):
        g = acc(v["country"], v["region"], v["city"], v["lat"], v["lon"])
        g.visits += 1
        g.seconds += v["duration_s"]
        g.point(v["lat"], v["lon"], v["duration_s"])
        g.date(v["start_date"])
    for s in _segments(f, conn):
        key, _ = group_key(level, s["start_country"], s["start_region"], s["start_city"], s["start_lat"], s["start_lon"])
        g = groups.get(key)
        if g is None:   # segment starting where no visit is recorded
            g = acc(s["start_country"], s["start_region"], s["start_city"], s["start_lat"], s["start_lon"])
            g.point(s["start_lat"], s["start_lon"], 1)
        g.km[s["type"]] += s["distance_m"] / 1000
        g.date(s["start_date"])
    if with_spend:
        for t in _expenses(f, conn):
            if t["lat"] is None or not f.in_area(t["lat"], t["lon"]):
                continue
            g = acc(t["country"], t["region"], t["city"], t["lat"], t["lon"])
            if not g.w:
                g.point(t["lat"], t["lon"], 1)
            g.spend += -t["amount"]
            g.spend_by_cat[t["category"]] += -t["amount"]
            g.days.add(t["date"])
    return groups


def _arcs(level: str, f: Filters, conn) -> list[dict[str, Any]]:
    """Curved-arc candidates between groups (city pairs). At world level only
    long trips (flights and car > 150 km); closer in, any inter-city trip."""
    arc_level = "city"
    min_km = LONG_TRIP_KM if level == "country" else LOCAL_TRIP_KM
    pairs: dict[str, dict[str, Any]] = {}
    for s in _segments(f, conn, area_on="either"):
        km = s["distance_m"] / 1000
        if km < min_km or (level == "country" and s["type"] not in LONG_TRIP_MODES):
            continue
        a_key, a_name = group_key(arc_level, s["start_country"], s["start_region"], s["start_city"], s["start_lat"], s["start_lon"])
        b_key, b_name = group_key(arc_level, s["end_country"], s["end_region"], s["end_city"], s["end_lat"], s["end_lon"])
        if a_key == b_key:
            continue
        (k1, n1, la1, lo1), (k2, n2, la2, lo2) = sorted(
            [(a_key, a_name, s["start_lat"], s["start_lon"]), (b_key, b_name, s["end_lat"], s["end_lon"])])
        pid = f"{k1}~{k2}"
        p = pairs.get(pid)
        if p is None:
            p = pairs[pid] = {"key": pid, "from_name": n1, "to_name": n2, "trips": 0, "km": 0.0,
                              "modes": defaultdict(int), "first": s["start_date"], "last": s["start_date"],
                              "_a": [0.0, 0.0, 0], "_b": [0.0, 0.0, 0]}
        p["trips"] += 1
        p["km"] += km
        p["modes"][s["type"]] += 1
        p["first"] = min(p["first"], s["start_date"])
        p["last"] = max(p["last"], s["start_date"])
        for slot, la, lo in ((p["_a"], la1, lo1), (p["_b"], la2, lo2)):
            slot[0] += la
            slot[1] += lo
            slot[2] += 1
    out = []
    for p in pairs.values():
        a, b = p.pop("_a"), p.pop("_b")
        p["from"] = [round(a[1] / a[2], 4), round(a[0] / a[2], 4)]
        p["to"] = [round(b[1] / b[2], 4), round(b[0] / b[2], 4)]
        p["km"] = round(p["km"], 1)
        p["modes"] = dict(p["modes"])
        out.append(p)
    out.sort(key=lambda p: -p["trips"])
    return out[:400]


def _places(f: Filters, conn) -> tuple[list[dict], list[dict]]:
    """(place clusters ≈100 m with labels, heat-map cells)."""
    labels = {(r["lat"], r["lon"]): (r["id"], r["label"]) for r in conn.execute("SELECT id, lat, lon, label FROM movement_places")}
    clusters: dict[tuple[float, float], dict[str, Any]] = {}
    for v in _visits(f, conn):
        k = (round(v["lat"], 3), round(v["lon"], 3))
        c = clusters.get(k)
        if c is None:
            c = clusters[k] = {"visits": 0, "seconds": 0, "types": defaultdict(int), "first": v["start_date"], "last": v["start_date"],
                               "city": v["city"], "country": v["country"]}
        c["visits"] += 1
        c["seconds"] += v["duration_s"]
        c["types"][v["semantic_type"]] += 1
        c["first"] = min(c["first"], v["start_date"])
        c["last"] = max(c["last"], v["start_date"])
    ranked = sorted(clusters.items(), key=lambda kv: -kv[1]["seconds"])
    places = []
    for (lat, lon), c in ranked[:PLACES_MAX]:
        label = labels.get((lat, lon))
        places.append({
            "key": f"place:{lat:.3f},{lon:.3f}", "lat": lat, "lon": lon,
            "visits": c["visits"], "seconds": c["seconds"],
            "semantic_type": max(c["types"].items(), key=lambda kv: kv[1])[0],
            "label": label[1] if label else None, "label_id": label[0] if label else None,
            "city": c["city"], "country": c["country"], "first": c["first"], "last": c["last"],
        })
    heat = [{"lat": lat, "lon": lon, "w": c["seconds"]} for (lat, lon), c in ranked[:HEAT_MAX]]
    return places, heat


def map_view(level: str, f: Filters, *, layers: Iterable[str] = ("places", "spending")) -> dict[str, Any]:
    """Everything the globe needs for one viewport, already aggregated."""
    layers = set(layers)
    if level not in LEVELS:
        raise ValueError("Livello non valido")
    with db.get_connection() as conn:
        out: dict[str, Any] = {"level": level, "geo_available": geo.available()}
        group_level = "city" if level == "place" else level
        # Spending is always aggregated (cheap) so totals include it; the bubbles only when asked.
        groups = _groups(group_level, f, conn, with_spend=True)
        bubbles = [g.payload() for g in groups.values() if g.visits or g.km]
        bubbles.sort(key=lambda b: -b["seconds"])
        out["bubbles"] = bubbles
        out["arcs"] = _arcs(level, f, conn)
        if "spending" in layers:
            colors = _category_colors(conn)
            spend = []
            for g in groups.values():
                if g.spend <= 0:
                    continue
                p = g.payload()
                top = next(iter(p["spend_by_category"]), "Other")
                spend.append({"key": p["key"], "name": p["name"], "lat": p["lat"], "lon": p["lon"],
                              "amount": p["spend"], "by_category": p["spend_by_category"],
                              "top_category": top, "color": colors.get(top, "#8A7864"), "days": len(g.days)})
            out["spending"] = sorted(spend, key=lambda s: -s["amount"])
        if level == "place":
            out["places"], out["heat"] = _places(f, conn)
        out["totals"] = _totals(groups.values())
    return out


def _totals(groups: Iterable[_Acc]) -> dict[str, Any]:
    km: dict[str, float] = defaultdict(float)
    visits = seconds = 0
    spend = 0.0
    by_cat: dict[str, float] = defaultdict(float)
    for g in groups:
        visits += g.visits
        seconds += g.seconds
        spend += g.spend
        for m, v in g.km.items():
            km[m] += v
        for c, v in g.spend_by_cat.items():
            by_cat[c] += v
    return {"visits": visits, "seconds": int(seconds), "km": round(sum(km.values()), 1),
            "km_by_mode": {m: round(v, 1) for m, v in sorted(km.items(), key=lambda kv: -kv[1])},
            "spend": round(spend, 2),
            "spend_by_category": {c: round(v, 2) for c, v in sorted(by_cat.items(), key=lambda kv: -kv[1])}}


# ── Details, selection, routes ────────────────────────────────────────────────

def _transactions_by_day(rows: list) -> list[dict[str, Any]]:
    days: dict[str, dict[str, Any]] = {}
    for t in sorted(rows, key=lambda r: (r["date"], r["id"]), reverse=True)[:TX_LIST_MAX]:
        d = days.setdefault(t["date"], {"date": t["date"], "total": 0.0, "place": t["city"] or None,
                                        "lat": t["lat"], "lon": t["lon"], "transactions": []})
        d["total"] = round(d["total"] - t["amount"], 2)
        d["transactions"].append({"id": t["id"], "description": t["description"], "amount": round(t["amount"], 2),
                                  "category": t["category"], "account": t["account"]})
    return list(days.values())


def group_detail(key: str, f: Filters) -> dict[str, Any]:
    level = level_of_key(key)
    with db.get_connection() as conn:
        groups = _groups(level, f, conn, with_spend=True)
        g = groups.get(key)
        if g is None:
            return {"key": key, "found": False}
        payload = g.payload()
        visits = [v for v in _visits(f, conn) if _key_matches(level, key, v["country"], v["region"], v["city"], v["lat"], v["lon"])]
        types: dict[str, int] = defaultdict(int)
        sub: dict[str, list] = defaultdict(lambda: [0, 0])
        sub_level = {"country": "region", "region": "city", "city": "place", "place": "place"}[level]
        labels = {f"place:{r['lat']:.3f},{r['lon']:.3f}": r["label"] for r in conn.execute("SELECT lat, lon, label FROM movement_places")}
        for v in visits:
            types[v["semantic_type"]] += 1
            sk, sn = group_key(sub_level, v["country"], v["region"], v["city"], v["lat"], v["lon"])
            sn = sn or labels.get(sk, "")
            sub[sn or sk][0] += 1
            sub[sn or sk][1] += v["duration_s"]
        txs = [t for t in _expenses(f, conn) if t["lat"] is not None
               and _key_matches(level, key, t["country"], t["region"], t["city"], t["lat"], t["lon"])]
        label = None
        if level == "place":
            lat, lon = (float(x) for x in key.split(":", 1)[1].split(","))
            row = conn.execute("SELECT id, label FROM movement_places WHERE lat = ? AND lon = ?", (lat, lon)).fetchone()
            label = {"id": row["id"], "label": row["label"]} if row else None
        payload.update({
            "found": True, "level": level, "label": label,
            "semantic_types": dict(sorted(types.items(), key=lambda kv: -kv[1])),
            "children": [{"name": n, "visits": c[0], "seconds": c[1]} for n, c in
                         sorted(sub.items(), key=lambda kv: -kv[1][1])[:12]] if level != "place" else [],
            "transactions_by_day": _transactions_by_day(txs),
            "days_with_spend": len({t["date"] for t in txs}),
        })
        return payload


def arc_detail(key: str, f: Filters) -> dict[str, Any]:
    try:
        k1, k2 = key.split("~", 1)
    except ValueError:
        raise ValueError("Chiave del viaggio non valida") from None
    trips = []
    with db.get_connection() as conn:
        for s in _segments(f, conn, area_on="none"):
            a = group_key("city", s["start_country"], s["start_region"], s["start_city"], s["start_lat"], s["start_lon"])[0]
            b = group_key("city", s["end_country"], s["end_region"], s["end_city"], s["end_lat"], s["end_lon"])[0]
            if {a, b} != {k1, k2}:
                continue
            trips.append({"date": s["start_date"], "start_time": s["start_time"], "mode": s["type"],
                          "km": round(s["distance_m"] / 1000, 1), "duration_s": s["duration_s"],
                          "from": s["start_city"] or None, "to": s["end_city"] or None})
    trips.sort(key=lambda t: t["start_time"], reverse=True)
    modes: dict[str, int] = defaultdict(int)
    for t in trips:
        modes[t["mode"]] += 1
    return {"key": key, "trips": trips[:200], "count": len(trips), "km": round(sum(t["km"] for t in trips), 1),
            "modes": dict(modes)}


def selection(f: Filters) -> dict[str, Any]:
    """Totals inside a lasso/box (`f.polygon` or `f.bbox`)."""
    if not f.polygon and not f.bbox:
        raise ValueError("Serve un'area da selezionare")
    with db.get_connection() as conn:
        groups = _groups("city", f, conn, with_spend=True)
        totals = _totals(groups.values())
        txs = [t for t in _expenses(f, conn) if t["lat"] is not None and f.in_area(t["lat"], t["lon"])]
        top = sorted((g.payload() for g in groups.values()), key=lambda p: -p["seconds"])[:10]
    totals["places"] = [{"key": p["key"], "name": p["name"], "seconds": p["seconds"], "visits": p["visits"]} for p in top]
    totals["transactions_by_day"] = _transactions_by_day(txs)
    return totals


def _days_between(a: str, b: str) -> int:
    return (date.fromisoformat(b) - date.fromisoformat(a)).days


def routes(f: Filters) -> dict[str, Any]:
    """Straight start→end lines per segment (timelinePath is not stored).
    Only for short ranges, to keep the payload small."""
    if not f.date_from or not f.date_to or _days_between(f.date_from, f.date_to) > ROUTES_MAX_DAYS:
        return {"lines": [], "limited": True, "max_days": ROUTES_MAX_DAYS}
    with db.get_connection() as conn:
        segs = _segments(f, conn, area_on="either")
    segs.sort(key=lambda s: -s["distance_m"])
    return {"limited": False, "max_days": ROUTES_MAX_DAYS, "lines": [
        {"mode": s["type"], "date": s["start_date"], "km": round(s["distance_m"] / 1000, 1),
         "coords": [[round(s["start_lon"], 5), round(s["start_lat"], 5)], [round(s["end_lon"], 5), round(s["end_lat"], 5)]]}
        for s in segs[:ROUTES_MAX_LINES]]}


def status() -> dict[str, Any]:
    with db.get_connection() as conn:
        seg = conn.execute("SELECT COUNT(*) n, MIN(start_date) a, MAX(start_date) b FROM movement_segments").fetchone()
        vis = conn.execute("SELECT COUNT(*) n, MIN(start_date) a, MAX(start_date) b FROM movement_visits").fetchone()
        modes = [r[0] for r in conn.execute("SELECT DISTINCT type FROM movement_segments ORDER BY type")]
        tx = conn.execute("SELECT MIN(date), MAX(date) FROM transactions").fetchone()
    starts = [x for x in (seg["a"], vis["a"]) if x]
    ends = [x for x in (seg["b"], vis["b"]) if x]
    return {"segments": seg["n"], "visits": vis["n"], "first": min(starts) if starts else None,
            "last": max(ends) if ends else None, "modes": modes, "geo_available": geo.available(),
            "transactions_first": tx[0], "transactions_last": tx[1]}


# ── Places (labels) ───────────────────────────────────────────────────────────

def set_place_label(lat: float, lon: float, label: str) -> dict[str, Any]:
    label = (label or "").strip()
    if not label:
        raise ValueError("L'etichetta non può essere vuota")
    if len(label) > 60:
        raise ValueError("Etichetta troppo lunga (max 60 caratteri)")
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        raise ValueError("Coordinate non valide")
    lat, lon = round(lat, 3), round(lon, 3)
    with db.get_connection() as conn:
        conn.execute("INSERT INTO movement_places (lat, lon, label) VALUES (?, ?, ?) "
                     "ON CONFLICT(lat, lon) DO UPDATE SET label = excluded.label", (lat, lon, label))
        row = conn.execute("SELECT id FROM movement_places WHERE lat = ? AND lon = ?", (lat, lon)).fetchone()
    return {"id": row["id"], "label": label}


def delete_place_label(place_id: int) -> bool:
    with db.get_connection() as conn:
        return conn.execute("DELETE FROM movement_places WHERE id = ?", (place_id,)).rowcount > 0


def list_place_labels() -> list[dict[str, Any]]:
    with db.get_connection() as conn:
        return [{"id": r["id"], "label": r["label"], "key": f"place:{r['lat']:.3f},{r['lon']:.3f}"}
                for r in conn.execute("SELECT id, lat, lon, label FROM movement_places ORDER BY label")]


# ── Trip flags ────────────────────────────────────────────────────────────────

def _valid_range(start: str, end: str) -> tuple[str, str]:
    try:
        a, b = date.fromisoformat(start), date.fromisoformat(end)
    except (TypeError, ValueError):
        raise ValueError("Date non valide (formato AAAA-MM-GG)") from None
    if b < a:
        raise ValueError("La data di fine precede quella di inizio")
    return a.isoformat(), b.isoformat()


def list_trip_flags() -> list[dict[str, Any]]:
    with db.get_connection() as conn:
        return [dict(r) for r in conn.execute("SELECT id, start_date, end_date, note FROM trip_flags ORDER BY start_date DESC")]


def create_trip_flag(start: str, end: str, note: str = "") -> dict[str, Any]:
    start, end = _valid_range(start, end)
    with db.get_connection() as conn:
        cur = conn.execute("INSERT INTO trip_flags (start_date, end_date, note, created_at) VALUES (?, ?, ?, ?)",
                           (start, end, (note or "").strip()[:200], datetime.now(timezone.utc).isoformat()))
        return {"id": cur.lastrowid, "start_date": start, "end_date": end, "note": (note or "").strip()[:200]}


def update_trip_flag(flag_id: int, start: str, end: str, note: str = "") -> dict[str, Any] | None:
    start, end = _valid_range(start, end)
    with db.get_connection() as conn:
        cur = conn.execute("UPDATE trip_flags SET start_date = ?, end_date = ?, note = ? WHERE id = ?",
                           (start, end, (note or "").strip()[:200], flag_id))
        if not cur.rowcount:
            return None
    return {"id": flag_id, "start_date": start, "end_date": end, "note": (note or "").strip()[:200]}


def delete_trip_flag(flag_id: int) -> bool:
    with db.get_connection() as conn:
        return conn.execute("DELETE FROM trip_flags WHERE id = ?", (flag_id,)).rowcount > 0


def _flag_ranges(conn, extra: list[tuple[str, str]] | None = None) -> list[tuple[str, str]]:
    ranges = [(r[0], r[1]) for r in conn.execute("SELECT start_date, end_date FROM trip_flags")]
    return ranges + (extra or [])


def _flagged(d: str, ranges: list[tuple[str, str]]) -> bool:
    return any(a <= d <= b for a, b in ranges)


def home_country(conn) -> str:
    row = conn.execute("SELECT country FROM movement_visits WHERE country <> '' GROUP BY country "
                       "ORDER BY SUM(duration_s) DESC LIMIT 1").fetchone()
    return row[0] if row else ""


def suggest_trip_flags(min_km: float = 30.0, gap_days: int = 2) -> list[dict[str, Any]]:
    """Runs of days spent abroad with car km: likely rental cars, taxis or lifts.
    Suggestions only — never stored until the user confirms them."""
    with db.get_connection() as conn:
        home = home_country(conn)
        if not home:
            return []
        abroad_days = {r["date"]: r["country"] for r in conn.execute(
            "SELECT date, country FROM movement_days WHERE country <> '' AND country <> ?", (home,))}
        car_km: dict[str, float] = defaultdict(float)
        for r in conn.execute("SELECT start_date, distance_m FROM movement_segments WHERE type = ?", (CAR,)):
            car_km[r[0]] += r[1] / 1000
        existing = _flag_ranges(conn)
    runs: list[dict[str, Any]] = []
    for d in sorted(abroad_days):
        cur = runs[-1] if runs else None
        if cur and _days_between(cur["end_date"], d) <= gap_days + 1 and cur["country"] == abroad_days[d]:
            cur["end_date"] = d
        else:
            runs.append({"start_date": d, "end_date": d, "country": abroad_days[d]})
    out = []
    names = geo.country_names()
    for run in runs:
        km = sum(v for d, v in car_km.items() if run["start_date"] <= d <= run["end_date"])
        if km < min_km:
            continue
        if any(not (b < run["start_date"] or a > run["end_date"]) for a, b in existing):
            continue
        cname = names.get(run["country"], run["country"])
        out.append({**run, "country_name": cname, "km_car": round(km, 1),
                    "note": f"Auto non mia in {cname} (noleggio/taxi?)"})
    return sorted(out, key=lambda r: r["start_date"], reverse=True)


# ── Fuel ──────────────────────────────────────────────────────────────────────

def list_fuel_prices() -> list[dict[str, Any]]:
    with db.get_connection() as conn:
        return [dict(r) for r in conn.execute("SELECT month, eur_per_litre FROM fuel_prices ORDER BY month DESC")]


def set_fuel_price(month: str, eur_per_litre: float) -> dict[str, Any]:
    if not re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", month or ""):
        raise ValueError("Mese non valido (formato AAAA-MM)")
    if not eur_per_litre or eur_per_litre <= 0 or eur_per_litre > 10:
        raise ValueError("Il prezzo deve essere maggiore di 0 €/l")
    with db.get_connection() as conn:
        conn.execute("INSERT INTO fuel_prices (month, eur_per_litre) VALUES (?, ?) "
                     "ON CONFLICT(month) DO UPDATE SET eur_per_litre = excluded.eur_per_litre", (month, eur_per_litre))
    return {"month": month, "eur_per_litre": eur_per_litre}


def fuel_report(exclude_flags: bool = True, year: int | None = None,
                extra_flags: list[tuple[str, str]] | None = None) -> dict[str, Any]:
    """Monthly reconciliation of car km (Timeline) against fuel spending."""
    with db.get_connection() as conn:
        ranges = _flag_ranges(conn, extra_flags) if exclude_flags else []
        home = home_country(conn)
        prices = {r[0]: r[1] for r in conn.execute("SELECT month, eur_per_litre FROM fuel_prices")}
        months: dict[str, dict[str, Any]] = {}

        def m(key: str) -> dict[str, Any]:
            return months.setdefault(key, {"month": key, "km": 0.0, "km_abroad": 0.0, "km_excluded": 0.0,
                                           "spend": 0.0, "refunds": 0.0, "fills": 0, "spend_excluded": 0.0})

        for r in conn.execute("SELECT start_date, distance_m, start_country FROM movement_segments WHERE type = ?", (CAR,)):
            km = r["distance_m"] / 1000
            row = m(r["start_date"][:7])
            if _flagged(r["start_date"], ranges):
                row["km_excluded"] += km
                continue
            row["km"] += km
            if home and r["start_country"] and r["start_country"] != home:
                row["km_abroad"] += km
        for r in conn.execute(f"SELECT {PURCHASE_DAY_SQL} date, t.description, COALESCE(t.amount_base, t.amount) amount "
                              "FROM transactions t WHERE t.category = ?",
                              (FUEL_CATEGORY,)):
            if not is_fuel_purchase(r["description"]):
                continue
            row = m(r["date"][:7])
            if _flagged(r["date"], ranges):
                row["spend_excluded"] += -r["amount"]
                continue
            if r["amount"] < 0:
                row["spend"] += -r["amount"]
                row["fills"] += 1
            else:
                row["refunds"] += r["amount"]

    lo, hi = CONSUMPTION_RANGE
    rows = []
    for key in sorted(months):
        if year and not key.startswith(str(year)):
            continue
        r = months[key]
        net = r["spend"] - r["refunds"]
        price = prices.get(key)
        litres = net / price if price and net > 0 else None
        l100 = litres / r["km"] * 100 if litres and r["km"] >= 1 else None
        eur100 = net / r["km"] * 100 if net > 0 and r["km"] >= 1 else None
        checks = []
        if l100 is not None and not (lo <= l100 <= hi):
            checks.append("consumo fuori 4–9 l/100 km")
        if r["km"] >= 50 and r["fills"] == 0:
            checks.append("km senza rifornimenti")
        if net > 0 and r["km"] < 1:
            checks.append("rifornimenti senza km")
        if net > 0 and not price:
            checks.append("prezzo del mese mancante")
        abroad_share = r["km_abroad"] / r["km"] if r["km"] else 0.0
        rows.append({
            "month": key, "km": round(r["km"], 1), "km_excluded": round(r["km_excluded"], 1),
            "km_abroad": round(r["km_abroad"], 1), "spend": round(r["spend"], 2), "refunds": round(r["refunds"], 2),
            "net_spend": round(net, 2), "spend_excluded": round(r["spend_excluded"], 2), "fills": r["fills"],
            "eur_per_litre": price, "litres": round(litres, 1) if litres else None,
            "l_per_100km": round(l100, 2) if l100 else None, "eur_per_100km": round(eur100, 2) if eur100 else None,
            "checks": checks, "check": bool(checks),
            "reliable": abroad_share <= ABROAD_UNRELIABLE_SHARE,
        })
    years: dict[str, dict[str, Any]] = {}
    for r in rows:
        y = years.setdefault(r["month"][:4], {"year": r["month"][:4], "km": 0.0, "net_spend": 0.0, "litres": 0.0,
                                              "fills": 0, "months_to_check": 0})
        y["km"] += r["km"]
        y["net_spend"] += r["net_spend"]
        y["litres"] += r["litres"] or 0
        y["fills"] += r["fills"]
        y["months_to_check"] += int(r["check"])
    for y in years.values():
        y["l_per_100km"] = round(y["litres"] / y["km"] * 100, 2) if y["km"] >= 1 and y["litres"] else None
        y["eur_per_100km"] = round(y["net_spend"] / y["km"] * 100, 2) if y["km"] >= 1 and y["net_spend"] > 0 else None
        y["km"], y["net_spend"], y["litres"] = round(y["km"], 1), round(y["net_spend"], 2), round(y["litres"], 1)
    return {"months": rows, "years": sorted(years.values(), key=lambda y: y["year"], reverse=True),
            "exclude_flags": exclude_flags, "consumption_range": list(CONSUMPTION_RANGE)}


def preview_trip_flag(start: str, end: str) -> dict[str, Any]:
    """How fuel totals change if [start, end] were flagged as not-my-car."""
    start, end = _valid_range(start, end)
    before = fuel_report(exclude_flags=True)
    after = fuel_report(exclude_flags=True, extra_flags=[(start, end)])
    b = {r["month"]: r for r in before["months"]}
    changed = []
    for r in after["months"]:
        old = b.get(r["month"])
        if old and (old["km"] != r["km"] or old["net_spend"] != r["net_spend"]):
            changed.append({"month": r["month"], "km_before": old["km"], "km_after": r["km"],
                            "spend_before": old["net_spend"], "spend_after": r["net_spend"],
                            "l_per_100km_before": old["l_per_100km"], "l_per_100km_after": r["l_per_100km"]})
    total = lambda rep, k: round(sum(r[k] for r in rep["months"]), 1)   # noqa: E731
    return {"start_date": start, "end_date": end,
            "km_before": total(before, "km"), "km_after": total(after, "km"),
            "spend_before": total(before, "net_spend"), "spend_after": total(after, "net_spend"),
            "months": changed}


# ── Homes over time & trips ───────────────────────────────────────────────────

@dataclass
class Home:
    id: int | None
    label: str
    lat: float
    lon: float
    radius_km: float
    start_date: str | None
    end_date: str | None

    def active(self, day: str) -> bool:
        return (not self.start_date or day >= self.start_date) and (not self.end_date or day <= self.end_date)

    def near(self, lat: float, lon: float) -> bool:
        return geo.haversine_km(self.lat, self.lon, lat, lon) <= self.radius_km


def _homes(conn) -> list[Home]:
    rows = conn.execute("SELECT id, label, lat, lon, radius_km, start_date, end_date FROM movement_homes ORDER BY start_date").fetchall()
    if rows:
        return [Home(**dict(r)) for r in rows]
    # Nothing configured: the city with most time ever, 30 km around it, forever.
    h = _home(conn)
    if h.get("lat") is None:
        return []
    return [Home(None, h["city"] or "Casa", h["lat"], h["lon"], 30.0, None, None)]


class HomeTimeline:
    def __init__(self, homes: list[Home]):
        self.homes = homes

    def active(self, day: str) -> list[Home]:
        return [h for h in self.homes if h.active(day)]

    def at_home(self, day: str, lat: float, lon: float) -> bool:
        act = self.active(day)
        return bool(act) and any(h.near(lat, lon) for h in act)

    def distance_km(self, day: str, lat: float, lon: float) -> float | None:
        act = self.active(day)
        return min(geo.haversine_km(h.lat, h.lon, lat, lon) for h in act) if act else None

    def country(self, day: str) -> str:
        act = self.active(day)
        return geo.locate(act[0].lat, act[0].lon).country if act else ""


def list_homes() -> list[dict[str, Any]]:
    with db.get_connection() as conn:
        rows = conn.execute("SELECT id, label, lat, lon, radius_km, start_date, end_date FROM movement_homes ORDER BY start_date").fetchall()
    return [dict(r) for r in rows]


def _valid_home(label: str, lat: float, lon: float, radius_km: float, start: str | None, end: str | None):
    label = (label or "").strip()
    if not label or len(label) > 60:
        raise ValueError("Nome della casa mancante o troppo lungo")
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        raise ValueError("Coordinate non valide")
    if not (0 < radius_km <= 300):
        raise ValueError("Il raggio deve essere tra 0 e 300 km")
    start = start or None
    end = end or None
    if start and end:
        start, end = _valid_range(start, end)
    else:
        for d in (start, end):
            if d:
                _valid_range(d, d)
    return label, lat, lon, radius_km, start, end


def create_home(label: str, lat: float, lon: float, radius_km: float = 30, start: str | None = None, end: str | None = None) -> dict:
    vals = _valid_home(label, lat, lon, radius_km, start, end)
    with db.get_connection() as conn:
        cur = conn.execute("INSERT INTO movement_homes (label, lat, lon, radius_km, start_date, end_date) VALUES (?, ?, ?, ?, ?, ?)", vals)
        return {"id": cur.lastrowid, "label": vals[0], "lat": vals[1], "lon": vals[2], "radius_km": vals[3],
                "start_date": vals[4], "end_date": vals[5]}


def update_home(home_id: int, label: str, lat: float, lon: float, radius_km: float, start: str | None, end: str | None) -> dict | None:
    vals = _valid_home(label, lat, lon, radius_km, start, end)
    with db.get_connection() as conn:
        if not conn.execute("UPDATE movement_homes SET label=?, lat=?, lon=?, radius_km=?, start_date=?, end_date=? WHERE id=?",
                            (*vals, home_id)).rowcount:
            return None
    return {"id": home_id, "label": vals[0], "lat": vals[1], "lon": vals[2], "radius_km": vals[3], "start_date": vals[4], "end_date": vals[5]}


def delete_home(home_id: int) -> bool:
    with db.get_connection() as conn:
        return conn.execute("DELETE FROM movement_homes WHERE id = ?", (home_id,)).rowcount > 0


def _shift(day: str, n: int) -> str:
    return (date.fromisoformat(day) + timedelta(days=n)).isoformat()


def _trip_runs(conn, f: Filters, timeline: HomeTimeline) -> list[tuple[str, str]]:
    """Runs of consecutive away days that count as a trip: at least two days,
    or a single day spent abroad."""
    where, params = f.date_sql("date")
    days = conn.execute(f"SELECT date, lat, lon, country FROM movement_days WHERE {where} ORDER BY date", params).fetchall()
    runs: list[list] = []
    for d in days:
        if timeline.at_home(d["date"], d["lat"], d["lon"]) or not timeline.active(d["date"]):
            continue
        abroad = bool(d["country"]) and d["country"] != timeline.country(d["date"])
        if runs and _days_between(runs[-1][1], d["date"]) == 1:
            runs[-1][1] = d["date"]
            runs[-1][2] = runs[-1][2] or abroad
        else:
            runs.append([d["date"], d["date"], abroad])
    return [(a, b) for a, b, abroad in runs if abroad or _days_between(a, b) >= 1]


def _trip_summary(conn, start: str, end: str, timeline: HomeTimeline, *, detail: bool = False) -> dict[str, Any] | None:
    names = geo.country_names()
    tf = Filters(date_from=start, date_to=end)
    visits = [v for v in _visits(tf, conn) if not timeline.at_home(v["start_date"], v["lat"], v["lon"])]
    # Outbound/return legs start the day before or end the day after.
    legs = Filters(date_from=_shift(start, -1), date_to=_shift(end, 1))
    def near_trip(lat: float, lon: float) -> bool:
        return any(geo.haversine_km(lat, lon, v["lat"], v["lon"]) <= LEG_MATCH_KM for v in visits)

    def in_trip(s) -> bool:
        if start <= s["start_date"] <= end:
            return True
        # Outbound leg (day before) must end, and the return leg (day after) must
        # start, where the trip actually took place — not some other outing.
        if s["start_date"] < start:
            return not timeline.at_home(start, s["end_lat"], s["end_lon"]) and near_trip(s["end_lat"], s["end_lon"])
        return not timeline.at_home(end, s["start_lat"], s["start_lon"]) and near_trip(s["start_lat"], s["start_lon"])

    segs = [s for s in _segments(legs, conn, area_on="none") if in_trip(s)]
    country_secs: dict[str, float] = defaultdict(float)
    city_secs: dict[tuple[str, str], list] = {}
    for v in visits:
        if v["country"]:
            country_secs[v["country"]] += v["duration_s"]
        k = (v["country"], v["city"] or "")
        c = city_secs.setdefault(k, [0.0, 0, 0.0, 0.0, 0.0])
        c[0] += v["duration_s"]
        c[1] += 1
        w = max(v["duration_s"], 1)
        c[2] += v["lat"] * w
        c[3] += v["lon"] * w
        c[4] += w
    if not visits and not segs:
        return None
    home_cc = timeline.country(start)
    countries = [c for c, _ in sorted(country_secs.items(), key=lambda kv: -kv[1])]
    cities = [k for k, _ in sorted(city_secs.items(), key=lambda kv: -kv[1][0]) if k[1]]
    abroad = [c for c in countries if c != home_cc]
    days = _days_between(start, end) + 1
    if days < 2 and not abroad:
        return None
    if abroad:
        # A second country only when it was a real part of the trip, not a layover.
        main = [abroad[0]] + [c for c in abroad[1:2] if country_secs[c] >= 0.3 * country_secs[abroad[0]]]
        name = ", ".join(names.get(c, c) for c in main)
    else:
        name = cities[0][1] if cities else "Viaggio"
    km: dict[str, float] = defaultdict(float)
    for s in segs:
        km[s["type"]] += s["distance_m"] / 1000
    txs = [t for t in _expenses(tf, conn) if t["category"] in TRIP_CATEGORIES]
    by_cat: dict[str, float] = defaultdict(float)
    for t in txs:
        by_cat[t["category"]] += -t["amount"]
    out: dict[str, Any] = {
        "id": start, "start_date": start, "end_date": end, "days": days, "name": name, "abroad": bool(abroad),
        "countries": [names.get(c, c) for c in countries],
        "country_codes": countries,
        "cities": [c[1] for c in cities[:5]],
        "km": round(sum(km.values())), "km_by_mode": {m: round(v) for m, v in sorted(km.items(), key=lambda kv: -kv[1]) if v >= 1},
        "spend": round(sum(by_cat.values()), 2),
        "spend_on_spot": round(sum(by_cat.values()), 2),
        "spend_travel": 0.0,
        "travel_costs": [],
        "spend_by_category": {c: round(v, 2) for c, v in sorted(by_cat.items(), key=lambda kv: -kv[1])},
    }
    if detail:
        segs.sort(key=lambda s: s["start_time"])
        out["movements"] = [{"date": s["start_date"], "start_time": s["start_time"], "mode": s["type"],
                             "km": round(s["distance_m"] / 1000, 1), "duration_s": s["duration_s"],
                             "from": s["start_city"] or None, "to": s["end_city"] or None,
                             "coords": [[round(s["start_lon"], 4), round(s["start_lat"], 4)], [round(s["end_lon"], 4), round(s["end_lat"], 4)]]}
                            for s in segs if s["distance_m"] >= 300]
        out["places"] = [{"key": f"tripcity:{c}|{n}", "name": n or "Luogo", "country": names.get(c, c),
                          "lat": round(v[2] / v[4], 4), "lon": round(v[3] / v[4], 4), "seconds": int(v[0]), "visits": v[1]}
                         for (c, n), v in sorted(city_secs.items(), key=lambda kv: -kv[1][0])[:40]]
        out["transactions_by_day"] = _transactions_by_day(txs)
        pts = [p for m in out["movements"] for p in m["coords"]] + [[p["lon"], p["lat"]] for p in out["places"]]
        if pts:
            out["bbox"] = [min(p[0] for p in pts), min(p[1] for p in pts), max(p[0] for p in pts), max(p[1] for p in pts)]
    return out


# ── Flights, lodging and other travel costs → the trip they belong to ──────────

_FLIGHT = re.compile(r"ryanair|easyjet|wizz|vueling|volotea|lufthansa|\bklm\b|air ?france|ita airways|alitalia|iberia|binter|"
                     r"norwegian air|\bsas\b|swiss int|tap air|aegean|turkish air|emirates|qatar|eurowings|transavia|\bjet2|airline|aerolinea",
                     re.IGNORECASE)
_LODGING = re.compile(r"hotel|hoteles|alojamiento|booking\.com|airbnb|hostel|b&b|\bbnb\b|coliving|residence|camping|\binn\b|"
                      r"resort|agriturismo|ostello|apartamento|guesthouse|motel", re.IGNORECASE)
_RENTAL = re.compile(r"hertz|thrifty|\bavis\b|europcar|sixt|rent ?a ?car|car rental|\brac\b|auto ?rei|goldcar|cicar|topcar|budget rent",
                     re.IGNORECASE)
_PACKAGE = re.compile(r"weroad|tour operator", re.IGNORECASE)
# Company seats printed on card statements: never evidence of a destination.
_SEAT_WORDS = {"amsterdam", "dublin", "luton", "milano", "milan", "london", "norwalk"}
_KIND_LABEL = {"flight": "volo", "lodging": "alloggio", "rental": "noleggio", "package": "pacchetto", "other": "viaggio"}
# kind → (max days bought before departure, which upcoming trip it belongs to)
_BEFORE_RULES = {"flight": 150, "lodging": 90, "rental": 90, "package": 180}


def _travel_kind(description: str, category: str) -> str | None:
    """Only purchases filed under Travel are travel costs; keywords just tell which kind."""
    if category != TRAVEL_CATEGORY:
        return None
    d = description or ""
    for kind, rx in (("flight", _FLIGHT), ("package", _PACKAGE), ("rental", _RENTAL), ("lodging", _LODGING)):
        if rx.search(d):
            return kind
    return "other"


def _destination_words(trip: dict[str, Any]) -> set[str]:
    en = geo.country_names_en()
    words = {w.lower() for w in trip["cities"]} | {c.lower() for c in trip["countries"]}
    words |= {en.get(c, "").lower() for c in trip["country_codes"]}
    return {w for w in words if len(w) >= 4 and w not in _SEAT_WORDS}


def _fits(kind: str, trip: dict[str, Any]) -> bool:
    if kind == "flight":
        return "FLYING" in trip["km_by_mode"]
    if kind == "package":
        return trip["abroad"]
    return trip["days"] >= 2      # lodging / rental: at least one night away


def _assign_travel_costs(conn, all_trips: list[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    """Each flight/hotel/rental purchase goes to at most one trip, by the most
    reliable evidence available: paid during it, names its destination, or
    bought shortly before the next trip that fits (a flight → a trip with a flight)."""
    by_start = sorted(all_trips, key=lambda t: t["start_date"])
    words = {t["id"]: _destination_words(t) for t in by_start}
    out: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for tx in _expenses(Filters(), conn):
        kind = _travel_kind(tx["description"], tx["category"])
        if not kind:
            continue
        day, desc = tx["date"], (tx["description"] or "").lower()
        target, reason = None, ""
        # Departure and return days included: airport food, the hotel paid on arrival.
        # (Packages excluded: they are paid for the next trip, never for the one just ending.)
        pad = 0 if kind == "package" else 1
        during = next((t for t in by_start if _shift(t["start_date"], -pad) <= day <= _shift(t["end_date"], pad)), None)
        if during:
            target, reason = during, ("pagato durante il viaggio" if t_in(during, day) else
                                      "pagato il giorno della partenza" if day < during["start_date"] else "pagato il giorno del rientro")
        if not target:
            for t in by_start:
                if t["start_date"] > day and _days_between(day, t["start_date"]) <= 180:
                    hit = next((w for w in words[t["id"]] if re.search(rf"\b{re.escape(w)}\b", desc)), None)
                    if hit:
                        target, reason = t, f"la descrizione cita {hit.title()}"
                        break
        if not target and kind in _BEFORE_RULES:
            nxt = next((t for t in by_start if t["start_date"] > day and _fits(kind, t)), None)
            if nxt and _days_between(day, nxt["start_date"]) <= _BEFORE_RULES[kind]:
                gap = _days_between(day, nxt["start_date"])
                target, reason = nxt, f"{_KIND_LABEL[kind]} pagato {gap} {'giorno' if gap == 1 else 'giorni'} prima della partenza"
        if target:
            out[target["id"]].append({"date": day, "description": tx["description"], "amount": round(-tx["amount"], 2),
                                      "kind": _KIND_LABEL[kind], "reason": reason})
    return out


def t_in(trip: dict[str, Any], day: str) -> bool:
    return trip["start_date"] <= day <= trip["end_date"]


def _attach_travel(trip: dict[str, Any], costs: list[dict[str, Any]]) -> dict[str, Any]:
    travel = round(sum(c["amount"] for c in costs), 2)
    trip["travel_costs"] = sorted(costs, key=lambda c: c["date"])
    trip["spend_travel"] = travel
    trip["spend"] = round(trip["spend_on_spot"] + travel, 2)
    trip.pop("country_codes", None)
    return trip


def _all_trips(conn, timeline: HomeTimeline) -> list[dict[str, Any]]:
    return [t for a, b in _trip_runs(conn, Filters(), timeline) if (t := _trip_summary(conn, a, b, timeline))]


def trips(f: Filters) -> list[dict[str, Any]]:
    """Clusters of consecutive days spent away from the home active at the time."""
    with db.get_connection() as conn:
        timeline = HomeTimeline(_homes(conn))
        if not timeline.homes:
            return []
        out = _summaries(conn, f, timeline)
    return sorted(out, key=lambda t: t["start_date"], reverse=True)


def _summaries(conn, f: Filters, timeline: HomeTimeline) -> list[dict[str, Any]]:
    """Trips overlapping the period. Travel costs are assigned over the whole
    history, so a flight bought before the period still finds its trip."""
    all_trips = _all_trips(conn, timeline)
    costs = _assign_travel_costs(conn, all_trips)
    return [_attach_travel(t, costs.get(t["id"], [])) for t in all_trips
            if not ((f.date_from and t["end_date"] < f.date_from) or (f.date_to and t["start_date"] > f.date_to))]


def trip_detail(start: str, end: str) -> dict[str, Any]:
    start, end = _valid_range(start, end)
    with db.get_connection() as conn:
        timeline = HomeTimeline(_homes(conn))
        t = _trip_summary(conn, start, end, timeline, detail=True)
        if t is None:
            raise ValueError("Nessun viaggio in queste date")
        costs = _assign_travel_costs(conn, _all_trips(conn, timeline))
    return _attach_travel(t, costs.get(t["id"], []))


# ── Highlights ────────────────────────────────────────────────────────────────

EARTH_KM = 40_075.0


def _home(conn) -> dict[str, Any]:
    """Home country/city (most time ever spent) and its time-weighted centre."""
    row = conn.execute(
        "SELECT country, region, city, SUM(duration_s * lat) / SUM(duration_s) lat, SUM(duration_s * lon) / SUM(duration_s) lon "
        "FROM movement_visits WHERE city <> '' AND duration_s > 0 GROUP BY country, region, city "
        "ORDER BY SUM(duration_s) DESC LIMIT 1").fetchone()
    return dict(row) if row else {"country": home_country(conn), "region": "", "city": "", "lat": None, "lon": None}


def highlights(f: Filters) -> dict[str, Any]:
    """A handful of headline facts for the period, for the at-a-glance page.
    "Away" uses the home that was active on each day (movement_homes)."""
    names = geo.country_names()
    cname = lambda c: names.get(c, c)   # noqa: E731
    with db.get_connection() as conn:
        timeline = HomeTimeline(_homes(conn))
        visits = _visits(f, conn)
        segs = _segments(f, conn)
        where, params = f.date_sql("date")
        days = conn.execute(f"SELECT date, lat, lon, country FROM movement_days WHERE {where}", params).fetchall()
        first_seen = {r[0]: r[1] for r in conn.execute(
            "SELECT country, MIN(start_date) FROM movement_visits WHERE country <> '' GROUP BY country")}
        trip_list = _summaries(conn, f, timeline) if timeline.homes else []

    country_days: dict[str, set[str]] = defaultdict(set)
    city_secs: dict[tuple[str, str], float] = defaultdict(float)
    farthest = None
    for v in visits:
        if v["country"]:
            country_days[v["country"]].add(v["start_date"])
        at_home = timeline.at_home(v["start_date"], v["lat"], v["lon"])
        if v["city"] and not at_home:
            city_secs[(v["country"], v["city"])] += v["duration_s"]
        d = timeline.distance_km(v["start_date"], v["lat"], v["lon"])
        if d is not None and (farthest is None or d > farthest[0]):
            farthest = (d, v)

    km: dict[str, float] = defaultdict(float)
    month_km: dict[str, float] = defaultdict(float)
    for s in segs:
        km[s["type"]] += s["distance_m"] / 1000
        month_km[s["start_date"][:7]] += s["distance_m"] / 1000
    total_km = sum(km.values())
    longest = max(segs, key=lambda s: s["distance_m"], default=None)

    away = [d for d in days if timeline.active(d["date"]) and not timeline.at_home(d["date"], d["lat"], d["lon"])]
    abroad = [d for d in away if d["country"] and d["country"] != timeline.country(d["date"])]
    away_cities = sorted(city_secs.items(), key=lambda kv: -kv[1])
    countries = sorted(country_days.items(), key=lambda kv: -len(kv[1]))
    new_countries = sorted((c for c, first in first_seen.items() if f.date_from and first >= f.date_from
                            and (not f.date_to or first <= f.date_to)), key=lambda c: first_seen[c])
    busiest = max(month_km.items(), key=lambda kv: kv[1], default=None)
    current = timeline.active(f.date_to or date.today().isoformat())
    top_trips = sorted(trip_list, key=lambda t: -t["spend"])[:3]

    return {
        "home": {"city": current[0].label if current else None,
                 "country": cname(geo.locate(current[0].lat, current[0].lon).country) if current else None},
        "countries": len(country_days),
        "cities": len({k for k in city_secs} | {(v["country"], v["city"]) for v in visits if v["city"]}),
        "km": round(total_km),
        "earth_laps": round(total_km / EARTH_KM, 2),
        "days_away": len(away),
        "days_abroad": len(abroad),
        "trips": len(trip_list),
        "modes": [{"mode": m, "km": round(v), "share": round(v / total_km, 3) if total_km else 0}
                  for m, v in sorted(km.items(), key=lambda kv: -kv[1])[:5] if v >= 1],
        "top_countries": [{"country": cname(c), "code": c, "days": len(d)} for c, d in countries[:6]],
        "new_countries": [{"country": cname(c), "code": c, "first": first_seen[c]} for c in new_countries],
        "favourite_city": {"city": away_cities[0][0][1], "country": cname(away_cities[0][0][0]),
                           "days": round(away_cities[0][1] / 86400, 1)} if away_cities else None,
        "longest_trip": {"from": longest["start_city"] or None, "to": longest["end_city"] or None,
                         "from_country": cname(longest["start_country"]) if longest["start_country"] else None,
                         "to_country": cname(longest["end_country"]) if longest["end_country"] else None,
                         "mode": longest["type"], "km": round(longest["distance_m"] / 1000), "date": longest["start_date"]}
        if longest else None,
        "farthest": {"city": farthest[1]["city"] or None, "country": cname(farthest[1]["country"]) if farthest[1]["country"] else None,
                     "km": round(farthest[0]), "date": farthest[1]["start_date"]} if farthest else None,
        "busiest_month": {"month": busiest[0], "km": round(busiest[1])} if busiest else None,
        "spend_travel": round(sum(t["spend"] for t in trip_list), 2),
        "spend_travel_top": [{"name": t["name"], "start_date": t["start_date"], "amount": t["spend"]} for t in top_trips],
    }


def get_trips(inputs: dict[str, Any] | None = None) -> str:
    inputs = inputs or {}
    found = trips(Filters(date_from=inputs.get("date_from"), date_to=inputs.get("date_to")))
    return json.dumps({"trips": found[: int(inputs.get("limit", 20))],
                       "note": "spend = spese sul posto (" + ", ".join(TRIP_CATEGORIES) + ") + voli/alloggi/noleggi abbinati al viaggio "
                               "(travel_costs, ciascuno con il motivo dell'abbinamento); acquisti generici esclusi."}, default=str)


def get_movement_highlights(inputs: dict[str, Any] | None = None) -> str:
    inputs = inputs or {}
    f = Filters(date_from=inputs.get("date_from"), date_to=inputs.get("date_to"))
    return json.dumps(highlights(f), default=str)


# ── Assistant / MCP tools (JSON in/out, no coordinates) ───────────────────────

def _strip_coords(obj: Any) -> Any:
    if isinstance(obj, dict):
        return {k: _strip_coords(v) for k, v in obj.items()
                if k not in {"lat", "lon", "from", "to", "coords"} and not (k == "key" and str(v).startswith(("place:", "cell:")))}
    if isinstance(obj, list):
        return [_strip_coords(v) for v in obj]
    return obj


def get_movement_summary(inputs: dict[str, Any] | None = None) -> str:
    inputs = inputs or {}
    level = inputs.get("level") or "country"
    if level not in ("country", "region", "city"):
        return json.dumps({"error": "level deve essere country, region o city"})
    f = Filters(date_from=inputs.get("date_from"), date_to=inputs.get("date_to"),
                modes=[m.upper() for m in inputs.get("modes") or []], category=inputs.get("category"))
    view = map_view(level, f)
    limit = int(inputs.get("limit", 20))
    result = {"level": level, "totals": view["totals"], "groups": view["bubbles"][:limit],
              "long_trips": view["arcs"][:limit],
              "note": "Spese collegate ai luoghi per giorno (luogo con più tempo trascorso), non per negozio."}
    return json.dumps(_strip_coords(result), default=str)


def get_fuel_report(inputs: dict[str, Any] | None = None) -> str:
    inputs = inputs or {}
    year = inputs.get("year")
    report = fuel_report(exclude_flags=bool(inputs.get("exclude_flags", True)), year=int(year) if year else None)
    return json.dumps(report, default=str)


def get_trip_flag_suggestions(inputs: dict[str, Any] | None = None) -> str:
    return json.dumps({"suggestions": suggest_trip_flags(), "existing": list_trip_flags()}, default=str)


TOOL_HANDLERS = {
    "get_trips": get_trips,
    "get_movement_highlights": get_movement_highlights,
    "get_movement_summary": get_movement_summary,
    "get_fuel_report": get_fuel_report,
    "get_trip_flag_suggestions": get_trip_flag_suggestions,
}
