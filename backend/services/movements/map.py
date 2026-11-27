"""The globe: bubbles, arcs, places and heat for a viewport; group and arc
details, lasso selections, straight-line routes, import status."""
from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable
from typing import TYPE_CHECKING, Any

from backend import geo
from backend.errors import InvalidInput
from backend.services.movements.core import (
    LEVELS,
    LOCAL_TRIP_KM,
    LONG_TRIP_KM,
    LONG_TRIP_MODES,
    Filters,
    _days_between,
    _expenses,
    _groups,
    _key_matches,
    _segments,
    _totals,
    _transactions_by_day,
    _visits,
    group_key,
    level_of_key,
)

if TYPE_CHECKING:
    from backend.container import Container

ROUTES_MAX_DAYS = 31


ROUTES_MAX_LINES = 3000


PLACES_MAX = 600


HEAT_MAX = 4000


def _arcs(level: str, f: Filters, repo) -> list[dict[str, Any]]:
    """Curved-arc candidates between groups (city pairs). At world level only
    long trips (flights and car > 150 km); closer in, any inter-city trip."""
    arc_level = "city"
    min_km = LONG_TRIP_KM if level == "country" else LOCAL_TRIP_KM
    pairs: dict[str, dict[str, Any]] = {}
    for s in _segments(f, repo, area_on="either"):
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


def _places(f: Filters, repo) -> tuple[list[dict], list[dict]]:
    """(place clusters ≈100 m with labels, heat-map cells)."""
    labels = {(r["lat"], r["lon"]): (r["id"], r["label"]) for r in repo.place_labels()}
    clusters: dict[tuple[float, float], dict[str, Any]] = {}
    for v in _visits(f, repo):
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


def map_view(c: Container, level: str, f: Filters, *, layers: Iterable[str] = ("places", "spending")) -> dict[str, Any]:
    """Everything the globe needs for one viewport, already aggregated."""
    layers = set(layers)
    if level not in LEVELS:
        raise InvalidInput("Livello non valido")
    repo = c.movements
    out: dict[str, Any] = {"level": level, "geo_available": geo.available()}
    group_level = "city" if level == "place" else level
    # Spending is always aggregated (cheap) so totals include it; the bubbles only when asked.
    groups = _groups(group_level, f, repo, with_spend=True)
    bubbles = [g.payload() for g in groups.values() if g.visits or g.km]
    bubbles.sort(key=lambda b: -b["seconds"])
    out["bubbles"] = bubbles
    out["arcs"] = _arcs(level, f, repo)
    if "spending" in layers:
        colors = repo.category_colors()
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
        out["places"], out["heat"] = _places(f, repo)
    out["totals"] = _totals(groups.values())
    return out


def group_detail(c: Container, key: str, f: Filters) -> dict[str, Any]:
    level = level_of_key(key)
    repo = c.movements
    groups = _groups(level, f, repo, with_spend=True)
    g = groups.get(key)
    if g is None:
        return {"key": key, "found": False}
    payload = g.payload()
    visits = [v for v in _visits(f, repo) if _key_matches(level, key, v["country"], v["region"], v["city"], v["lat"], v["lon"])]
    types: dict[str, int] = defaultdict(int)
    sub: dict[str, list] = defaultdict(lambda: [0, 0])
    sub_level = {"country": "region", "region": "city", "city": "place", "place": "place"}[level]
    labels = {f"place:{r['lat']:.3f},{r['lon']:.3f}": r["label"] for r in repo.place_labels()}
    for v in visits:
        types[v["semantic_type"]] += 1
        sk, sn = group_key(sub_level, v["country"], v["region"], v["city"], v["lat"], v["lon"])
        sn = sn or labels.get(sk, "")
        sub[sn or sk][0] += 1
        sub[sn or sk][1] += v["duration_s"]
    txs = [t for t in _expenses(f, repo) if t["lat"] is not None
           and _key_matches(level, key, t["country"], t["region"], t["city"], t["lat"], t["lon"])]
    label = None
    if level == "place":
        lat, lon = (float(x) for x in key.split(":", 1)[1].split(","))
        row = repo.place_label_at(lat, lon)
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


def arc_detail(c: Container, key: str, f: Filters) -> dict[str, Any]:
    try:
        k1, k2 = key.split("~", 1)
    except ValueError:
        raise InvalidInput("Chiave del viaggio non valida") from None
    trips = []
    repo = c.movements
    for s in _segments(f, repo, area_on="none"):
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


def selection(c: Container, f: Filters) -> dict[str, Any]:
    """Totals inside a lasso/box (`f.polygon` or `f.bbox`)."""
    if not f.polygon and not f.bbox:
        raise InvalidInput("Serve un'area da selezionare")
    repo = c.movements
    groups = _groups("city", f, repo, with_spend=True)
    totals = _totals(groups.values())
    txs = [t for t in _expenses(f, repo) if t["lat"] is not None and f.in_area(t["lat"], t["lon"])]
    top = sorted((g.payload() for g in groups.values()), key=lambda p: -p["seconds"])[:10]
    totals["places"] = [{"key": p["key"], "name": p["name"], "seconds": p["seconds"], "visits": p["visits"]} for p in top]
    totals["transactions_by_day"] = _transactions_by_day(txs)
    return totals


def routes(c: Container, f: Filters) -> dict[str, Any]:
    """Straight start→end lines per segment (timelinePath is not stored).
    Only for short ranges, to keep the payload small."""
    if not f.date_from or not f.date_to or _days_between(f.date_from, f.date_to) > ROUTES_MAX_DAYS:
        return {"lines": [], "limited": True, "max_days": ROUTES_MAX_DAYS}
    repo = c.movements
    segs = _segments(f, repo, area_on="either")
    segs.sort(key=lambda s: -s["distance_m"])
    return {"limited": False, "max_days": ROUTES_MAX_DAYS, "lines": [
        {"mode": s["type"], "date": s["start_date"], "km": round(s["distance_m"] / 1000, 1),
         "coords": [[round(s["start_lon"], 5), round(s["start_lat"], 5)], [round(s["end_lon"], 5), round(s["end_lat"], 5)]]}
        for s in segs[:ROUTES_MAX_LINES]]}


def status(c: Container) -> dict[str, Any]:
    repo = c.movements
    counts = repo.status()
    seg, vis, modes, tx = counts["segments"], counts["visits"], counts["modes"], counts["transactions"]
    starts = [x for x in (seg["a"], vis["a"]) if x]
    ends = [x for x in (seg["b"], vis["b"]) if x]
    return {"segments": seg["n"], "visits": vis["n"], "first": min(starts) if starts else None,
            "last": max(ends) if ends else None, "modes": modes, "geo_available": geo.available(),
            "transactions_first": tx[0], "transactions_last": tx[1]}
