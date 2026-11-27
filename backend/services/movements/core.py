"""Filters, grouping keys and the raw loaders every movement view builds on.

Raw rows never leave this package ungrouped."""
from __future__ import annotations

import math
import re
from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import TYPE_CHECKING, Any

from backend import geo
from backend.db.repositories.movements import CAR
from backend.errors import InvalidInput

if TYPE_CHECKING:
    pass

LEVELS = ("country", "region", "city", "place")


LONG_TRIP_MODES = {"FLYING", CAR}


LONG_TRIP_KM = 150.0


LOCAL_TRIP_KM = 20.0


TX_LIST_MAX = 300


# Not "spending at a place": bank transfers, payment orders and direct debits
# (rent, loans, utilities) — unless filed under Travel (e.g. a share of a trip).
NOT_PLACE_SPENDING = re.compile(
    r"bonifico|ordenes? (de )?pago|transferencia|transfer\b|adeudo|addebito|sepa\b|giroconto|domiciliaci", re.IGNORECASE)


NOT_PLACE_CATEGORIES = {"Housing", "Bills"}


TRAVEL_CATEGORY = "Travel"


def is_place_spending(description: str, category: str) -> bool:
    if category == TRAVEL_CATEGORY:
        return True
    return category not in NOT_PLACE_CATEGORIES and not NOT_PLACE_SPENDING.search(description or "")


# Grid sizes (degrees) used when a point has no country/region/city.
_GRID = {"country": 5.0, "region": 1.0, "city": 0.1, "place": 0.001}


@dataclass
class Filters:
    date_from: str | None = None
    date_to: str | None = None
    modes: list[str] = field(default_factory=list)
    category: str | None = None
    bbox: tuple[float, float, float, float] | None = None   # west, south, east, north
    polygon: list[list[float]] | None = None                # [[lon, lat], ...]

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
        raise InvalidInput("bbox non valido: attesi 4 numeri separati da virgola") from None
    if not (-90 <= s <= n <= 90) or not (-540 <= w <= 540 and -540 <= e <= 540):
        raise InvalidInput("bbox fuori intervallo")
    wrap = lambda x: ((x + 180) % 360) - 180   # noqa: E731
    if e - w >= 360:
        return None
    return wrap(w), s, wrap(e), n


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
        raise InvalidInput("Chiave di gruppo non valida")
    return kind


def _visits(f: Filters, repo) -> list:
    rows = repo.visits(f.date_from, f.date_to)
    days = _category_days(f, repo)
    return [r for r in rows if f.in_area(r["lat"], r["lon"]) and (days is None or r["start_date"] in days)]


def _segments(f: Filters, repo, *, area_on: str = "start") -> list:
    rows = repo.segments(f.date_from, f.date_to, f.modes)
    days = _category_days(f, repo)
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


def _expenses(f: Filters, repo, *, ignore_category: bool = False) -> list:
    """Spending in range, dated on the purchase day and joined to that day's
    main place. Transfers, direct debits, rent and bills are left out."""
    rows = repo.expenses(f.date_from, f.date_to)
    excluded = repo.not_spending_categories()
    out = []
    for r in rows:
        if r["category"] in excluded or not is_place_spending(r["description"], r["category"]):
            continue
        if not ignore_category and f.category and r["category"] != f.category:
            continue
        out.append(r)
    return out


def _category_days(f: Filters, repo) -> set[str] | None:
    """With a category filter, the globe only shows days with that spending."""
    if not f.category:
        return None
    return repo.spending_days(f.category, f.date_from, f.date_to)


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


def _groups(level: str, f: Filters, repo, *, with_spend: bool) -> dict[str, _Acc]:
    groups: dict[str, _Acc] = {}

    def acc(country, region, city, lat, lon) -> _Acc:
        key, name = group_key(level, country, region, city, lat, lon)
        g = groups.get(key)
        if g is None:
            g = groups[key] = _Acc(key, name, country)
        return g

    for v in _visits(f, repo):
        g = acc(v["country"], v["region"], v["city"], v["lat"], v["lon"])
        g.visits += 1
        g.seconds += v["duration_s"]
        g.point(v["lat"], v["lon"], v["duration_s"])
        g.date(v["start_date"])
    for s in _segments(f, repo):
        key, _ = group_key(level, s["start_country"], s["start_region"], s["start_city"], s["start_lat"], s["start_lon"])
        found = groups.get(key)
        if found is not None:
            g = found
        else:   # segment starting where no visit is recorded
            g = acc(s["start_country"], s["start_region"], s["start_city"], s["start_lat"], s["start_lon"])
            g.point(s["start_lat"], s["start_lon"], 1)
        g.km[s["type"]] += s["distance_m"] / 1000
        g.date(s["start_date"])
    if with_spend:
        for t in _expenses(f, repo):
            if t["lat"] is None or not f.in_area(t["lat"], t["lon"]):
                continue
            g = acc(t["country"], t["region"], t["city"], t["lat"], t["lon"])
            if not g.w:
                g.point(t["lat"], t["lon"], 1)
            g.spend += -t["amount"]
            g.spend_by_cat[t["category"]] += -t["amount"]
            g.days.add(t["date"])
    return groups


def _totals(groups: Iterable[_Acc]) -> dict[str, Any]:
    km: dict[str, float] = defaultdict(float)
    visits = 0
    seconds: float = 0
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


def _transactions_by_day(rows: list) -> list[dict[str, Any]]:
    days: dict[str, dict[str, Any]] = {}
    for t in sorted(rows, key=lambda r: (r["date"], r["id"]), reverse=True)[:TX_LIST_MAX]:
        d = days.setdefault(t["date"], {"date": t["date"], "total": 0.0, "place": t["city"] or None,
                                        "lat": t["lat"], "lon": t["lon"], "transactions": []})
        d["total"] = round(d["total"] - t["amount"], 2)
        d["transactions"].append({"id": t["id"], "description": t["description"], "amount": round(t["amount"], 2),
                                  "category": t["category"], "account": t["account"]})
    return list(days.values())


def _days_between(a: str, b: str) -> int:
    return (date.fromisoformat(b) - date.fromisoformat(a)).days


def _shift(day: str, n: int) -> str:
    return (date.fromisoformat(day) + timedelta(days=n)).isoformat()


def _valid_range(start: str, end: str) -> tuple[str, str]:
    try:
        a, b = date.fromisoformat(start), date.fromisoformat(end)
    except (TypeError, ValueError):
        raise InvalidInput("Date non valide (formato AAAA-MM-GG)") from None
    if b < a:
        raise InvalidInput("La data di fine precede quella di inizio")
    return a.isoformat(), b.isoformat()
