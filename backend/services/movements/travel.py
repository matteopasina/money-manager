"""Trips (runs of days away from the home active at the time), the travel
costs that belong to them, and the headline highlights."""
from __future__ import annotations

import re
from bisect import bisect_left, bisect_right
from collections import defaultdict
from typing import TYPE_CHECKING, Any

from backend import geo
from backend.errors import InvalidInput
from backend.services.movements.core import (
    TRAVEL_CATEGORY,
    Filters,
    _days_between,
    _expenses,
    _segments,
    _shift,
    _transactions_by_day,
    _valid_range,
    _visits,
)
from backend.services.movements.homes import HomeTimeline, _homes

if TYPE_CHECKING:
    from backend.container import Container

LEG_MATCH_KM = 150                   # a trip's outbound/return leg must end/start this close to one of its places


# What a trip "costs": spending on the spot. Flights (Travel), shopping and
# anything else bought while away are not counted as trip spending.
TRIP_CATEGORIES = ("Food", "Groceries", "Transport", "Entertainment")


def _trip_runs(repo, f: Filters, timeline: HomeTimeline) -> list[tuple[str, str]]:
    """Runs of consecutive away days that count as a trip: at least two days,
    or a single day spent abroad."""
    days = repo.days(f.date_from, f.date_to)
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


class _Preloaded:
    """Visits, segments and expenses for every trip, read with a few queries
    instead of three per trip (D1 counts queries per request, and each result
    costs conversion time in a Worker). A trip's slice is the same rows, in
    the same order, that its own range queries return."""

    def __init__(self, repo, runs: list[tuple[str, str]], expenses: list):
        spans: list[list[str]] = []
        for a, b in sorted((_shift(a, -1), _shift(b, 1)) for a, b in runs):
            if spans and a <= spans[-1][1]:
                spans[-1][1] = max(spans[-1][1], b)
            else:
                spans.append([a, b])
        ranges = [(a, b) for a, b in spans]
        self.visits = repo.visits_in(ranges) if ranges else []
        self.segments = repo.segments_in(ranges) if ranges else []
        self.expenses = expenses
        self._keys = {"visits": [v["start_date"] for v in self.visits],
                      "segments": [s["start_date"] for s in self.segments]}
        order = sorted(range(len(expenses)), key=lambda i: expenses[i]["date"])
        self._expense_order = order
        self._expense_keys = [expenses[i]["date"] for i in order]

    def _slice(self, kind: str, start: str, end: str) -> list:
        keys = self._keys[kind]
        return getattr(self, kind)[bisect_left(keys, start):bisect_right(keys, end)]

    def visits_between(self, start: str, end: str) -> list:
        return self._slice("visits", start, end)

    def segments_between(self, start: str, end: str) -> list:
        return self._slice("segments", start, end)

    def expenses_between(self, start: str, end: str) -> list:
        """In the full history's order (transactions rowid), like a range query."""
        lo, hi = bisect_left(self._expense_keys, start), bisect_right(self._expense_keys, end)
        return [self.expenses[i] for i in sorted(self._expense_order[lo:hi])]


def _trip_summary(repo, start: str, end: str, timeline: HomeTimeline, *, detail: bool = False,
                  pre: _Preloaded | None = None) -> dict[str, Any] | None:
    names = geo.country_names()
    tf = Filters(date_from=start, date_to=end)
    # Outbound/return legs start the day before or end the day after.
    legs = Filters(date_from=_shift(start, -1), date_to=_shift(end, 1))
    if pre is None:
        raw_visits, raw_segs, raw_txs = _visits(tf, repo), _segments(legs, repo, area_on="none"), _expenses(tf, repo)
    else:
        raw_visits = pre.visits_between(start, end)
        raw_segs = pre.segments_between(_shift(start, -1), _shift(end, 1))
        raw_txs = pre.expenses_between(start, end)
    visits = [v for v in raw_visits if not timeline.at_home(v["start_date"], v["lat"], v["lon"])]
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

    segs = [s for s in raw_segs if in_trip(s)]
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
    txs = [t for t in raw_txs if t["category"] in TRIP_CATEGORIES]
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


def _assign_travel_costs(repo, all_trips: list[dict[str, Any]], expenses: list | None = None) -> dict[str, list[dict[str, Any]]]:
    """Each flight/hotel/rental purchase goes to at most one trip, by the most
    reliable evidence available: paid during it, names its destination, or
    bought shortly before the next trip that fits (a flight → a trip with a flight)."""
    by_start = sorted(all_trips, key=lambda t: t["start_date"])
    words = {t["id"]: _destination_words(t) for t in by_start}
    # Each trip's window with the departure/return day (pad 1) or without (pad 0).
    windows = {pad: [(_shift(t["start_date"], -pad), _shift(t["end_date"], pad), t) for t in by_start] for pad in (0, 1)}
    patterns: dict[str, re.Pattern] = {}
    out: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for tx in (_expenses(Filters(), repo) if expenses is None else expenses):
        kind = _travel_kind(tx["description"], tx["category"])
        if not kind:
            continue
        day, desc = tx["date"], (tx["description"] or "").lower()
        target, reason = None, ""
        # Departure and return days included: airport food, the hotel paid on arrival.
        # (Packages excluded: they are paid for the next trip, never for the one just ending.)
        pad = 0 if kind == "package" else 1
        during = next((t for a, b, t in windows[pad] if a <= day <= b), None)
        if during:
            target, reason = during, ("pagato durante il viaggio" if t_in(during, day) else
                                      "pagato il giorno della partenza" if day < during["start_date"] else "pagato il giorno del rientro")
        if not target:
            horizon = _shift(day, 180)
            for t in by_start:
                if day < t["start_date"] <= horizon:
                    hit = next((w for w in words[t["id"]]
                                if (patterns.get(w) or patterns.setdefault(w, re.compile(rf"\b{re.escape(w)}\b"))).search(desc)), None)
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


def _all_trips(repo, timeline: HomeTimeline, expenses: list | None = None) -> list[dict[str, Any]]:
    runs = _trip_runs(repo, Filters(), timeline)
    pre = _Preloaded(repo, runs, _expenses(Filters(), repo) if expenses is None else expenses)
    return [t for a, b in runs if (t := _trip_summary(repo, a, b, timeline, pre=pre))]


def trips(c: Container, f: Filters) -> list[dict[str, Any]]:
    """Clusters of consecutive days spent away from the home active at the time."""
    repo = c.movements
    timeline = HomeTimeline(_homes(repo))
    if not timeline.homes:
        return []
    out = _summaries(repo, f, timeline)
    return sorted(out, key=lambda t: t["start_date"], reverse=True)


def _summaries(repo, f: Filters, timeline: HomeTimeline) -> list[dict[str, Any]]:
    """Trips overlapping the period. Travel costs are assigned over the whole
    history, so a flight bought before the period still finds its trip."""
    expenses = _expenses(Filters(), repo)
    all_trips = _all_trips(repo, timeline, expenses)
    costs = _assign_travel_costs(repo, all_trips, expenses)
    return [_attach_travel(t, costs.get(t["id"], [])) for t in all_trips
            if not ((f.date_from and t["end_date"] < f.date_from) or (f.date_to and t["start_date"] > f.date_to))]


def trip_detail(c: Container, start: str, end: str) -> dict[str, Any]:
    start, end = _valid_range(start, end)
    repo = c.movements
    timeline = HomeTimeline(_homes(repo))
    t = _trip_summary(repo, start, end, timeline, detail=True)
    if t is None:
        raise InvalidInput("Nessun viaggio in queste date")
    expenses = _expenses(Filters(), repo)
    costs = _assign_travel_costs(repo, _all_trips(repo, timeline, expenses), expenses)
    return _attach_travel(t, costs.get(t["id"], []))


EARTH_KM = 40_075.0


def highlights(c: Container, f: Filters) -> dict[str, Any]:
    """A handful of headline facts for the period, for the at-a-glance page.
    "Away" uses the home that was active on each day (movement_homes)."""
    names = geo.country_names()
    cname = lambda c: names.get(c, c)   # noqa: E731
    repo = c.movements
    timeline = HomeTimeline(_homes(repo))
    visits = _visits(f, repo)
    segs = _segments(f, repo)
    days = repo.days(f.date_from, f.date_to)
    first_seen = repo.first_seen_countries()
    trip_list = _summaries(repo, f, timeline) if timeline.homes else []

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
    current = timeline.active(f.date_to or c.clock.today().isoformat())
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
