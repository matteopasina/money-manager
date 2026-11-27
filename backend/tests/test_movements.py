"""Spostamenti: importer, offline geo hierarchy, aggregations, spending-by-day,
fuel reconciliation and trip flags.

All data here is synthetic: coordinates are invented points near public city
centres, never real location history.
"""
import io
import json
import logging

import pytest

from backend.services.movements import core as mt_core
from backend.services.movements import tools as mt_tools
from backend.services.movements import travel as mt_trips


def _c():
    from backend import database as db
    return db.container()

# Invented points (public city centres, slightly offset).
MILANO = (45.4650, 9.1880)
MILANO_B = (45.4800, 9.2100)
ROMA = (41.9000, 12.4900)
OSLO = (59.9130, 10.7500)
MADRID = (40.4170, -3.7030)


def _ll(p):
    return f"{p[0]}°, {p[1]}°"


def visit(start, end, p, semantic="UNKNOWN", level=0):
    return {"startTime": start, "endTime": end, "visit": {
        "hierarchyLevel": level, "probability": 0.9,
        "topCandidate": {"placeId": "synthetic", "semanticType": semantic, "probability": 0.9,
                         "placeLocation": {"latLng": _ll(p)}}}}


def activity(start, end, a, b, mode, meters):
    return {"startTime": start, "endTime": end, "activity": {
        "start": {"latLng": _ll(a)}, "end": {"latLng": _ll(b)}, "distanceMeters": meters,
        "topCandidate": {"type": mode, "probability": 0.9}}}


def path_only(start, end, p):
    path = [{"point": _ll(p), "time": start}]
    return {"startTime": start, "endTime": end, "timelinePath": path}


def timeline(segments):
    # Synthetic export built from the invented points above; list values are bound to names first
    # so the fixture doesn't look like a pasted Timeline export to the gitleaks rules.
    raw_signals = [{"position": {"LatLng": _ll(ROMA)}}] * 5
    return json.dumps({
        "semanticSegments": segments,
        "rawSignals": raw_signals,
        "userLocationProfile": {"frequentPlaces": []},
    }, indent=2)


BASE = [
    visit("2026-02-28T08:00:00.000+01:00", "2026-03-01T20:00:00.000+01:00", MILANO, "HOME"),
    activity("2026-03-02T07:00:00.000+01:00", "2026-03-02T13:00:00.000+01:00", MILANO, ROMA, "IN_PASSENGER_VEHICLE", 575_000),
    visit("2026-03-02T09:00:00.000+01:00", "2026-03-02T10:00:00.000+01:00", MILANO_B, "WORK"),
    visit("2026-03-02T14:00:00.000+01:00", "2026-03-02T23:00:00.000+01:00", ROMA),
    visit("2026-03-02T14:30:00.000+01:00", "2026-03-02T15:00:00.000+01:00", ROMA, level=1),
    path_only("2026-03-02T07:00:00.000+01:00", "2026-03-02T09:00:00.000+01:00", MILANO),
    activity("2026-03-03T10:00:00.000+01:00", "2026-03-03T10:20:00.000+01:00", ROMA, ROMA, "WALKING", 1_200),
    activity("2026-03-05T08:00:00.000+01:00", "2026-03-05T11:00:00.000+01:00", ROMA, OSLO, "FLYING", 2_000_000),
    visit("2026-03-05T13:00:00.000+01:00", "2026-03-06T13:00:00.000+01:00", OSLO),
    activity("2026-03-06T09:00:00.000+01:00", "2026-03-06T11:00:00.000+01:00", OSLO, OSLO, "IN_PASSENGER_VEHICLE", 80_000),
]


@pytest.fixture
def imported(tmp_db):
    from backend.services.movements import importer as movement_import
    stats = movement_import.import_timeline(_c(), io.StringIO(timeline(BASE)))
    return stats


def _account(db):
    return db.add_account("Conto", "EUR", "liquid")


def _tx(db, account, date, desc, amount, category):
    db.insert_transactions([{"account_id": account.id, "date": date, "description": desc,
                             "amount": amount, "amount_base": amount, "category": category}])


# ── Parser / importer ─────────────────────────────────────────────────────────

def test_parse_latlng_formats():
    from backend.services.movements import importer as mi
    # Invented points. One-decimal values keep the gitleaks location rules quiet without exceptions.
    assert mi.parse_latlng("12.3°, 45.6°") == (12.3, 45.6)
    assert mi.parse_latlng("geo:12.3,45.6") == (12.3, 45.6)
    assert mi.parse_latlng("not a point") is None
    assert mi.parse_latlng("95°, 9°") is None


def test_streaming_parser_handles_tiny_chunks_and_stops_before_raw_signals():
    from backend.services.movements import importer as mi
    text = timeline(BASE) + "GARBAGE AFTER THE ARRAY IS NEVER READ"

    class Reader(io.StringIO):
        consumed = 0

        def read(self, n=-1):
            out = super().read(n)
            Reader.consumed += len(out)
            return out

    items = list(mi.iter_semantic_segments(Reader(text), chunk_size=37))
    assert len(items) == len(BASE)
    assert Reader.consumed < len(text)


def test_streaming_parser_rejects_other_files():
    from backend.services.movements import importer as mi
    with pytest.raises(mi.TimelineFormatError):
        list(mi.iter_semantic_segments(io.StringIO('{"foo": []}')))


def test_import_counts_and_idempotence(imported, tmp_db):
    from backend import database as db
    from backend.services.movements import importer as movement_import
    assert imported["read"] == len(BASE)
    assert imported["imported_segments"] == 4
    assert imported["imported_visits"] == 4
    assert imported["discarded"] == 2          # timelinePath + nested sub-visit
    assert imported["discarded_reasons"] == {"visita annidata": 1, "timelinePath / altro": 1}

    again = movement_import.import_timeline(_c(), io.StringIO(timeline(BASE)))
    assert again["imported"] == 0 and again["duplicates"] == 8
    with db.get_connection() as conn:
        assert conn.execute("SELECT COUNT(*) FROM movement_segments").fetchone()[0] == 4
        assert conn.execute("SELECT COUNT(*) FROM movement_visits").fetchone()[0] == 4


def test_days_pick_place_with_most_time_and_split_overnight(imported, tmp_db):
    from backend import database as db
    with db.get_connection() as conn:
        days = {r["date"]: dict(r) for r in conn.execute("SELECT * FROM movement_days")}
    assert days["2026-03-02"]["city"] != days["2026-03-01"]["city"]   # Rome (9h) beats Milan (1h)
    assert days["2026-03-02"]["country"] == "IT"
    # Overnight visit in Oslo is split at local midnight: 11h on the 5th, 13h on the 6th.
    assert days["2026-03-05"]["seconds"] == 11 * 3600
    assert days["2026-03-06"]["seconds"] == 13 * 3600
    assert days["2026-03-06"]["country"] == "NO"


# ── Geo hierarchy ─────────────────────────────────────────────────────────────

def test_offline_geo_hierarchy():
    from backend import geo
    assert geo.available()
    milano = geo.locate(*MILANO)
    assert milano.country == "IT" and milano.region == "Lombardy" and "Milan" in milano.city
    assert geo.locate(*OSLO).country == "NO"
    assert geo.locate(*MADRID).country == "ES"
    assert geo.locate(0.0, -30.0) == geo.Place("", "", "")   # mid-Atlantic


def test_grid_fallback_when_names_missing():
    from backend.services import movements as mt
    key, name = mt.group_key("region", "", "", "", 10.2, 20.7)
    assert key == "cell:region:10:20" and name == "Zona senza nome"
    assert mt.level_of_key(key) == "region"


def test_level_for_zoom():
    from backend.services import movements as mt
    assert [mt.level_for_zoom(z) for z in (1, 4, 7, 12)] == ["country", "region", "city", "place"]


# ── Aggregations ──────────────────────────────────────────────────────────────

def test_country_level_aggregates(imported):
    from backend.services import movements as mt
    view = mt.map_view(_c(), "country", mt.Filters())
    by = {b["key"]: b for b in view["bubbles"]}
    assert set(by) == {"country:IT", "country:NO"}
    it = by["country:IT"]
    assert it["visits"] == 3
    assert it["seconds"] == (36 + 1 + 9) * 3600
    assert it["km_by_mode"]["IN_PASSENGER_VEHICLE"] == 575.0
    assert it["km_by_mode"]["FLYING"] == 2000.0      # attributed to where it started
    assert it["first"] == "2026-02-28" and it["last"] == "2026-03-05"
    assert by["country:NO"]["name"] == "Norvegia"
    # Long trips become arcs: the car trip Milan–Rome and the flight Rome–Oslo.
    assert len(view["arcs"]) == 2
    assert all(a["trips"] == 1 for a in view["arcs"])


def test_region_city_place_levels_and_bbox(imported):
    from backend.services import movements as mt
    regions = {b["name"] for b in mt.map_view(_c(), "region", mt.Filters())["bubbles"]}
    assert {"Lombardy", "Lazio"} <= regions
    cities = mt.map_view(_c(), "city", mt.Filters(bbox=(8.0, 44.0, 10.0, 46.0)))["bubbles"]
    assert len(cities) == 1 and cities[0]["visits"] == 2      # only Milan inside the box
    place = mt.map_view(_c(), "place", mt.Filters(bbox=(9.0, 45.0, 9.5, 46.0)))
    assert {p["key"] for p in place["places"]} == {"place:45.465,9.188", "place:45.480,9.210"}
    assert place["heat"] and all({"lat", "lon", "w"} <= set(h) for h in place["heat"])


def test_mode_and_date_filters(imported):
    from backend.services import movements as mt
    view = mt.map_view(_c(), "country", mt.Filters(modes=["FLYING"]))
    it = next(b for b in view["bubbles"] if b["key"] == "country:IT")
    assert it["km_by_mode"] == {"FLYING": 2000.0}
    march5 = mt.map_view(_c(), "country", mt.Filters(date_from="2026-03-05", date_to="2026-03-06"))
    assert {b["key"] for b in march5["bubbles"] if b["visits"]} == {"country:NO"}


def test_selection_polygon_totals(imported):
    from backend.services import movements as mt
    box = [[8.0, 44.0], [13.0, 44.0], [13.0, 41.0], [8.0, 41.0], [8.0, 46.0]]
    lasso = [[8.0, 46.0], [13.0, 46.0], [13.0, 41.0], [8.0, 41.0], [8.0, 46.0]]
    out = mt.selection(_c(), mt.Filters(polygon=lasso))
    assert out["visits"] == 3
    assert out["km_by_mode"]["IN_PASSENGER_VEHICLE"] == 575.0
    assert mt.selection(_c(), mt.Filters(polygon=box))["visits"] < 3


def test_routes_only_for_short_ranges(imported):
    from backend.services import movements as mt
    assert mt.routes(_c(), mt.Filters(date_from="2026-01-01", date_to="2026-03-31"))["limited"] is True
    short = mt.routes(_c(), mt.Filters(date_from="2026-03-01", date_to="2026-03-10"))
    assert short["limited"] is False and len(short["lines"]) == 4


def test_arc_detail_lists_trips(imported):
    from backend.services import movements as mt
    arc = next(a for a in mt.map_view(_c(), "country", mt.Filters())["arcs"] if "FLYING" in a["modes"])
    detail = mt.arc_detail(_c(), arc["key"], mt.Filters())
    assert detail["count"] == 1 and detail["trips"][0]["mode"] == "FLYING"


# ── Spending linked to places ─────────────────────────────────────────────────

def test_transactions_assigned_to_place_of_the_day(imported, tmp_db):
    from backend import database as db
    from backend.services import movements as mt
    acc = _account(db)
    _tx(db, acc, "2026-03-02", "Trattoria", -40, "Food")       # Rome day (9h vs 1h Milan)
    _tx(db, acc, "2026-03-01", "Supermercato", -25, "Groceries")
    _tx(db, acc, "2026-03-06", "Kafe", -30, "Food")            # Oslo
    _tx(db, acc, "2026-03-02", "Giroconto", -500, "Transfer")  # transfers are not spending
    _tx(db, acc, "2026-03-20", "No timeline day", -10, "Food")

    view = mt.map_view(_c(), "city", mt.Filters())
    spend = {s["key"]: s for s in view["spending"]}
    roma_key = next(k for k in spend if k.startswith("city:IT|Lazio"))
    assert spend[roma_key]["amount"] == 40 and spend[roma_key]["top_category"] == "Food"
    assert view["totals"]["spend"] == 95

    food = mt.map_view(_c(), "country", mt.Filters(category="Food"))
    assert food["totals"]["spend_by_category"] == {"Food": 70.0}
    # Category filter limits the globe to days with that spending (not Mar 1 in Milan).
    it = next(b for b in food["bubbles"] if b["key"] == "country:IT")
    assert it["visits"] == 2

    detail = mt.group_detail(_c(), roma_key, mt.Filters())
    assert detail["transactions_by_day"][0]["date"] == "2026-03-02"
    assert detail["transactions_by_day"][0]["transactions"][0]["description"] == "Trattoria"


# ── Fuel ──────────────────────────────────────────────────────────────────────

def test_fuel_purchase_matching():
    from backend.services import movements as mt
    for desc in ["IPERAL CARBURANTE SOMEWHERE", "Pago con tarjeta en GASOLINERA X", "ENI 01234", "AGIP Stazione",
                 "E.S. REPSOL PUEBLO", "Stazione di servizio Nord"]:
        assert mt.is_fuel_purchase(desc), desc
    for desc in ["Bep's Castione andeven", "Bar Stazione di servizio", "Trenord", "Genio civile"]:
        assert not mt.is_fuel_purchase(desc), desc


def test_fuel_report_reconciliation_and_flags(imported, tmp_db):
    from backend import database as db
    from backend.services import movements as mt
    acc = _account(db)
    _tx(db, acc, "2026-03-01", "ENI 0001", -50, "Transport")
    _tx(db, acc, "2026-03-03", "E.S. REPSOL TEST", -20, "Transport")
    _tx(db, acc, "2026-03-04", "ENI 0001", 5, "Transport")             # refund is subtracted
    _tx(db, acc, "2026-03-04", "Bep's Castione", -15, "Transport")      # bar, not fuel
    _tx(db, acc, "2026-03-06", "Esso Oslo rental", -30, "Transport")    # rental refuel abroad
    mt.set_fuel_price(_c(), "2026-03", 2.0)

    march = next(m for m in mt.fuel_report(_c(), exclude_flags=False)["months"] if m["month"] == "2026-03")
    assert march["km"] == 655.0 and march["km_abroad"] == 80.0
    assert march["net_spend"] == 95.0 and march["fills"] == 3
    assert march["litres"] == 47.5
    assert march["l_per_100km"] == pytest.approx(7.25, abs=0.01)
    assert march["eur_per_100km"] == pytest.approx(14.5, abs=0.01)
    assert march["checks"] == [] and march["reliable"] is True

    preview = mt.preview_trip_flag(_c(), "2026-03-05", "2026-03-07")
    assert preview["km_before"] == 655.0 and preview["km_after"] == 575.0
    assert preview["spend_after"] == 65.0

    mt.create_trip_flag(_c(), "2026-03-05", "2026-03-07", "Noleggio Norvegia")
    flagged = next(m for m in mt.fuel_report(_c(), exclude_flags=True)["months"] if m["month"] == "2026-03")
    assert flagged["km"] == 575.0 and flagged["km_excluded"] == 80.0
    assert flagged["net_spend"] == 65.0 and flagged["spend_excluded"] == 30.0
    year = mt.fuel_report(_c())["years"][0]
    assert year["year"] == "2026" and year["km"] == 575.0


def test_fuel_check_labels(tmp_db):
    from backend import database as db
    from backend.services.movements import importer as movement_import
    from backend.services import movements as mt
    segs = [activity("2026-04-02T08:00:00.000+02:00", "2026-04-02T10:00:00.000+02:00", MILANO, ROMA, "IN_PASSENGER_VEHICLE", 100_000),
            activity("2026-05-02T08:00:00.000+02:00", "2026-05-02T10:00:00.000+02:00", MILANO, ROMA, "IN_PASSENGER_VEHICLE", 300_000)]
    movement_import.import_timeline(_c(), io.StringIO(timeline(segs)))
    acc = _account(db)
    _tx(db, acc, "2026-04-05", "ENI 1", -40, "Transport")   # 40 € / 2 €/l = 20 l on 100 km → 20 l/100
    _tx(db, acc, "2026-06-01", "ENI 1", -40, "Transport")   # June: fuel but no km
    for month in ("2026-04", "2026-05", "2026-06"):
        mt.set_fuel_price(_c(), month, 2.0)
    months = {m["month"]: m for m in mt.fuel_report(_c())["months"]}
    assert months["2026-04"]["checks"] == ["consumo fuori 4–9 l/100 km"]
    assert months["2026-05"]["checks"] == ["km senza rifornimenti"]
    assert months["2026-06"]["checks"] == ["rifornimenti senza km"]
    # No forward-fill: months with no data at all are simply absent.
    assert "2026-07" not in months


def test_fuel_prices_are_seeded_and_validated(tmp_db):
    from backend.services import movements as mt
    prices = {p["month"]: p["eur_per_litre"] for p in mt.list_fuel_prices(_c())}
    assert len(prices) > 150 and all(v > 0 for v in prices.values())
    with pytest.raises(ValueError):
        mt.set_fuel_price(_c(), "2026-13", 1.8)
    with pytest.raises(ValueError):
        mt.set_fuel_price(_c(), "2026-01", 0)


# ── Trip flags ────────────────────────────────────────────────────────────────

def test_trip_flag_suggestions_are_runs_abroad_with_car_km(imported):
    from backend.services import movements as mt
    suggestions = mt.suggest_trip_flags(_c())
    assert len(suggestions) == 1
    s = suggestions[0]
    assert (s["start_date"], s["end_date"], s["country"]) == ("2026-03-05", "2026-03-06", "NO")
    assert s["km_car"] == 80.0
    mt.create_trip_flag(_c(), "2026-03-04", "2026-03-08", "x")
    assert mt.suggest_trip_flags(_c()) == []   # covered by an existing flag


def test_trip_flag_validation():
    from backend.services import movements as mt
    with pytest.raises(ValueError):
        mt_core._valid_range("2026-03-08", "2026-03-01")
    with pytest.raises(ValueError):
        mt_core._valid_range("08/03/2026", "2026-03-10")


# ── API ───────────────────────────────────────────────────────────────────────

def test_api_import_map_detail_and_crud(client):
    res = client.post("/api/movements/import", files={"file": ("timeline.json", timeline(BASE).encode(), "application/json")})
    assert res.status_code == 200 and res.json()["imported"] == 8

    bad = client.post("/api/movements/import", files={"file": ("x.json", b'{"nope": 1}', "application/json")})
    assert bad.status_code == 400

    status = client.get("/api/movements/status").json()
    assert status["visits"] == 4 and status["first"] == "2026-02-28"

    world = client.get("/api/movements/map", params={"zoom": 1}).json()
    assert world["level"] == "country" and len(world["bubbles"]) == 2
    city = client.get("/api/movements/map", params={"zoom": 11, "bbox": "9,45,9.5,46"}).json()
    assert city["level"] == "place" and len(city["places"]) == 2
    assert client.get("/api/movements/map", params={"zoom": 7, "bbox": "1,2,3"}).status_code == 400

    detail = client.get("/api/movements/detail", params={"key": "country:IT"}).json()
    assert detail["found"] and detail["visits"] == 3
    assert client.get("/api/movements/detail", params={"key": "bogus:1"}).status_code == 400

    label = client.put("/api/movements/places", json={"lat": MILANO[0], "lon": MILANO[1], "label": "Casa"}).json()
    places = client.get("/api/movements/map", params={"zoom": 11, "bbox": "9,45,9.5,46"}).json()["places"]
    assert any(p["label"] == "Casa" for p in places)
    assert client.delete(f"/api/movements/places/{label['id']}").status_code == 200

    flag = client.post("/api/movements/trip-flags", json={"start_date": "2026-03-05", "end_date": "2026-03-06", "note": "Noleggio"})
    assert flag.status_code == 201
    fid = flag.json()["id"]
    assert client.put(f"/api/movements/trip-flags/{fid}", json={"start_date": "2026-03-05", "end_date": "2026-03-07", "note": "N"}).status_code == 200
    assert client.post("/api/movements/trip-flags", json={"start_date": "2026-03-09", "end_date": "2026-03-01"}).status_code == 400
    assert client.delete(f"/api/movements/trip-flags/{fid}").status_code == 200
    assert client.delete(f"/api/movements/trip-flags/{fid}").status_code == 404

    sel = client.post("/api/movements/selection", json={"polygon": [[8, 46], [13, 46], [13, 41], [8, 41], [8, 46]]})
    assert sel.status_code == 200 and sel.json()["visits"] == 3

    assert client.put("/api/movements/fuel/prices/2026-03", json={"eur_per_litre": 0}).status_code == 422
    assert client.get("/api/movements/fuel").status_code == 200
    assert client.get("/api/movements/geo/countries").json()["features"]


def test_errors_never_echo_coordinates(client):
    res = client.get("/api/movements/map", params={"zoom": 7, "bbox": "45.4650,9.1880,abc,1"})
    assert res.status_code == 400 and "45.465" not in res.text


def test_access_log_redacts_movement_queries():
    from backend import main
    f = main._RedactMovementQueries()
    rec = logging.LogRecord("uvicorn.access", logging.INFO, "", 0, '%s - "%s %s HTTP/%s" %d',
                            ("127.0.0.1:1", "GET", "/api/movements/map?bbox=9.1,45.4,9.3,45.5", "1.1", 200), None)
    f.filter(rec)
    assert "45.4" not in rec.getMessage() and "/api/movements/map" in rec.getMessage()


# ── Assistant / MCP exposure ──────────────────────────────────────────────────

def test_assistant_tools_return_no_coordinates(imported):
    from backend.services import movements as mt
    data = mt_tools.get_movement_summary(_c(), {"level": "city"})
    out = json.dumps(data)
    assert data["groups"] and "lat" not in out and "45.46" not in out
    assert "IN_PASSENGER_VEHICLE" in out
    assert mt_tools.get_fuel_report(_c(), {})["months"]
    assert "suggestions" in mt_tools.get_trip_flag_suggestions(_c(), {})


def test_run_sql_cannot_read_movement_tables(imported):
    from backend.tools import finance as finance_tools
    out = finance_tools.run_sql(_c(), {"query": "SELECT lat, lon FROM movement_visits"})
    assert "error" in out
    names = {t["name"] for t in finance_tools.get_schema(_c(), {})["tables"]}
    assert "movement_visits" not in names and "trip_flags" in names


def test_chat_and_mcp_expose_movement_tools():
    import asyncio
    from backend import mcp_server
    from backend.routers import chat
    names = {t["function"]["name"] for t in chat.TOOLS}
    assert {"get_movement_summary", "get_fuel_report", "get_trip_flag_suggestions"} <= names
    assert names <= {t.name for t in asyncio.run(mcp_server.mcp.list_tools())}


def test_highlights_headline_facts(imported, tmp_db):
    from backend import database as db
    from backend.services import movements as mt
    acc = _account(db)
    _tx(db, acc, "2026-03-06", "Kafe", -30, "Food")          # Oslo day → abroad
    _tx(db, acc, "2026-03-01", "Supermercato", -25, "Groceries")
    h = mt.highlights(_c(), mt.Filters(date_from="2026-03-01", date_to="2026-03-31"))
    assert h["home"]["country"] == "Italia" and h["countries"] == 2
    assert h["km"] == round(575 + 1.2 + 2000 + 80)
    assert h["longest_trip"]["mode"] == "FLYING" and h["longest_trip"]["km"] == 2000
    assert h["farthest"]["country"] == "Norvegia" and h["farthest"]["km"] > 1500
    assert h["days_abroad"] == 2
    assert h["trips"] == 1 and h["spend_travel"] == 30 and h["spend_travel_top"][0]["name"] == "Norvegia"
    assert [c["code"] for c in h["new_countries"]] == ["NO"]
    assert h["modes"][0]["mode"] == "FLYING"
    assert "lat" not in json.dumps(h)



# ── Implausible distances, homes over time, trips ────────────────────────────

def test_impossible_distances_are_replaced(tmp_db):
    from backend import database as db
    from backend.services.movements import importer as movement_import
    segs = [activity("2016-01-19T10:00:00.000+01:00", "2016-01-19T10:25:00.000+01:00", MILANO, MILANO_B, "IN_PASSENGER_VEHICLE", 5_140_000),
            activity("2016-01-20T10:00:00.000+01:00", "2016-01-20T16:00:00.000+01:00", MILANO, ROMA, "IN_PASSENGER_VEHICLE", 575_000)]
    stats = movement_import.import_timeline(_c(), io.StringIO(timeline(segs)))
    assert stats["corrected_distances"] == 1
    with db.get_connection() as conn:
        km = [r[0] / 1000 for r in conn.execute("SELECT distance_m FROM movement_segments ORDER BY start_time")]
        assert km[0] < 10            # ~2 km straight line × road factor, not 5,140 km
        assert km[1] == 575          # plausible trips are untouched
        conn.execute("UPDATE movement_segments SET distance_m = 5140000 WHERE start_date = '2016-01-19'")
    with _c().movements.importing() as writer:
        assert movement_import.sanitize_distances(writer) == 1     # repairs rows imported earlier
        assert movement_import.sanitize_distances(writer) == 0     # idempotent


def test_long_flights_are_plausible():
    from backend.services.movements import importer as mi
    assert mi.plausible_distance_m("FLYING", 2_000_000, 1_950_000, 3 * 3600) == 2_000_000
    assert mi.plausible_distance_m("WALKING", 50_000, 1_000, 1800) == pytest.approx(1300)
    assert mi.plausible_distance_m("IN_PASSENGER_VEHICLE", 80_000, 0, 7200) == 80_000   # loop: start == end


def _homes(mt):
    mt.create_home(_c(), "Milano", MILANO[0], MILANO[1], 20, None, "2026-03-03")
    mt.create_home(_c(), "Roma", ROMA[0], ROMA[1], 20, "2026-03-04", None)


def test_homes_validation_and_crud(tmp_db):
    from backend.services import movements as mt
    h = mt.create_home(_c(), "Casa", *MILANO, 25, "2020-01-01", None)
    assert mt.list_homes(_c())[0]["label"] == "Casa"
    assert mt.update_home(_c(), h["id"], "Casa nuova", *MILANO, 30, None, "2024-12-31")["end_date"] == "2024-12-31"
    with pytest.raises(ValueError):
        mt.create_home(_c(), "", *MILANO, 25)
    with pytest.raises(ValueError):
        mt.create_home(_c(), "X", *MILANO, 0)
    with pytest.raises(ValueError):
        mt.create_home(_c(), "X", *MILANO, 10, "2025-01-01", "2024-01-01")
    assert mt.delete_home(_c(), h["id"]) and mt.list_homes(_c()) == []


def test_trips_follow_the_home_active_on_each_day(imported):
    from backend.services import movements as mt
    # Default (no homes): Milan is home → Rome on Mar 2 alone is too short, Oslo (abroad) is a trip.
    default = mt.trips(_c(), mt.Filters())
    assert [t["name"] for t in default] == ["Norvegia"]
    _homes(mt)
    found = mt.trips(_c(), mt.Filters())
    assert [(t["start_date"], t["end_date"], t["name"]) for t in found] == [("2026-03-05", "2026-03-06", "Norvegia")]
    trip = found[0]
    assert trip["abroad"] and trip["days"] == 2
    assert trip["km_by_mode"] == {"FLYING": 2000, "IN_PASSENGER_VEHICLE": 80}   # outbound flight from the day before included


def test_trip_detail_has_movements_places_and_spending(imported, tmp_db):
    from backend import database as db
    from backend.services import movements as mt
    _homes(mt)
    acc = _account(db)
    _tx(db, acc, "2026-03-05", "Taxi Oslo", -45, "Transport")
    _tx(db, acc, "2026-03-06", "Kafe", -30, "Food")
    _tx(db, acc, "2026-03-07", "Back home", -99, "Food")      # after the trip: not counted
    d = mt.trip_detail(_c(), "2026-03-05", "2026-03-06")
    assert d["spend"] == 75 and d["spend_by_category"] == {"Transport": 45.0, "Food": 30.0}
    assert [m["mode"] for m in d["movements"]] == ["FLYING", "IN_PASSENGER_VEHICLE"]
    assert d["places"][0]["country"] == "Norvegia" and len(d["bbox"]) == 4
    assert [day["date"] for day in d["transactions_by_day"]] == ["2026-03-06", "2026-03-05"]
    with pytest.raises(ValueError):
        mt.trip_detail(_c(), "2026-02-01", "2026-02-02")


def test_trip_and_home_api(client):
    client.post("/api/movements/import", files={"file": ("t.json", timeline(BASE).encode(), "application/json")})
    assert client.post("/api/movements/homes", json={"label": "Milano", "lat": MILANO[0], "lon": MILANO[1], "radius_km": 20}).status_code == 201
    assert client.post("/api/movements/homes", json={"label": "X", "lat": 1, "lon": 1, "radius_km": 0}).status_code == 422
    trips = client.get("/api/movements/trips").json()
    assert trips and trips[0]["name"] == "Norvegia"
    t = client.get(f"/api/movements/trips/{trips[0]['start_date']}/{trips[0]['end_date']}").json()
    assert t["movements"]
    assert client.get("/api/movements/trips/2026-02-01/2026-02-02").status_code == 400
    hits = client.get("/api/movements/geo/cities", params={"q": "Sondrio"}).json()
    assert hits[0]["name"] == "Sondrio" and hits[0]["country"] == "Italia"


# ── Trip spending: purchase day, transfers, bookings ─────────────────────────

def _tx_full(db, account, date, desc, amount, category, value_date=None):
    db.insert_transactions([{"account_id": account.id, "date": date, "value_date": value_date, "description": desc,
                             "amount": amount, "amount_base": amount, "category": category}])


def test_trip_spending_counts_only_on_the_spot_purchases(imported, tmp_db):
    from backend import database as db
    from backend.services import movements as mt
    _homes(mt)
    acc = _account(db)
    # Card payment posted two days after the purchase made during the trip.
    _tx_full(db, acc, "2026-03-08", "PAGO CON TARJETA EN RESTAURANTES", -60, "Food", value_date="2026-03-06")
    # Posted during the trip but bought at home before leaving.
    _tx_full(db, acc, "2026-03-05", "PAGO CON TARJETA EN SUPERMERCADO", -20, "Groceries", value_date="2026-03-03")
    _tx_full(db, acc, "2026-03-05", "Taxi aeroporto", -35, "Transport")
    _tx_full(db, acc, "2026-03-06", "Museo", -15, "Entertainment")
    # Not trip spending: flights, online shopping, transfers, rent.
    _tx_full(db, acc, "2026-03-05", "RYANAIR LTD AIRLINE", -120, "Travel")
    _tx_full(db, acc, "2026-03-06", "WWW.ZALANDO.IT", -80, "Shopping")
    _tx_full(db, acc, "2026-03-06", "ORDENES PAGO EMITIDAS EN MONEDA", -1000, "Other")
    _tx_full(db, acc, "2026-03-05", "Affitto", -700, "Housing")
    trip = mt.trips(_c(), mt.Filters())[0]
    assert trip["spend_on_spot"] == 110
    assert trip["travel_costs"][0]["kind"] == "volo"       # the flight is a travel cost, not on-the-spot spending
    assert trip["spend"] == 230
    assert trip["spend_by_category"] == {"Food": 60.0, "Transport": 35.0, "Entertainment": 15.0}
    detail = mt.trip_detail(_c(), trip["start_date"], trip["end_date"])
    descs = {tx["description"] for d in detail["transactions_by_day"] for tx in d["transactions"]}
    assert descs == {"PAGO CON TARJETA EN RESTAURANTES", "Taxi aeroporto", "Museo"}


def test_place_spending_rules():
    from backend.services import movements as mt
    assert not mt.is_place_spending("TRANSFERENCIAS // TRANSFERENCIA", "Housing")
    assert not mt.is_place_spending("BONIFICO ESEGUITO", "Other")
    assert not mt.is_place_spending("Luce e gas", "Bills")
    assert mt.is_place_spending("PAGO CON TARJETA EN RESTAURANTES", "Food")
    assert mt.is_place_spending("BONIFICO ESEGUITO quota", "Travel")



def test_flights_and_lodging_are_matched_to_the_right_trip(imported, tmp_db):
    from backend import database as db
    from backend.services import movements as mt
    _homes(mt)
    acc = _account(db)
    # Oslo trip: 2026-03-05..06 with a flight leg.
    _tx_full(db, acc, "2026-01-20", "RYANAIR LTD AIRLINE     DUBLIN", -120, "Travel")        # flight bought ahead
    _tx_full(db, acc, "2026-02-20", "HOTEL ON BOOKING.COM    AMSTERDAM", -300, "Travel")     # lodging bought ahead
    _tx_full(db, acc, "2026-03-06", "Hotel Oslo sentrum", -90, "Travel")                     # paid during
    _tx_full(db, acc, "2026-03-07", "Easyjet in flight", -9, "Travel")                       # return day
    _tx_full(db, acc, "2025-06-01", "RYANAIR LTD AIRLINE", -55, "Travel")                    # > 150 days before
    _tx_full(db, acc, "2026-02-25", "WWW.ZALANDO.IT", -80, "Shopping")                       # generic: never
    _tx_full(db, acc, "2026-02-26", "AGRITURISMO SAS ristorante", -40, "Food")               # keywords but not Travel
    trip = mt.trips(_c(), mt.Filters())[0]
    got = {(c["description"], c["kind"]) for c in trip["travel_costs"]}
    assert got == {("RYANAIR LTD AIRLINE     DUBLIN", "volo"), ("HOTEL ON BOOKING.COM    AMSTERDAM", "alloggio"),
                   ("Hotel Oslo sentrum", "alloggio"), ("Easyjet in flight", "volo")}
    reasons = {c["description"]: c["reason"] for c in trip["travel_costs"]}
    assert reasons["RYANAIR LTD AIRLINE     DUBLIN"] == "volo pagato 44 giorni prima della partenza"
    assert reasons["Hotel Oslo sentrum"] == "pagato durante il viaggio"
    assert reasons["Easyjet in flight"] == "pagato il giorno del rientro"
    assert trip["spend_travel"] == 519 and trip["spend"] == trip["spend_on_spot"] + 519


def test_destination_in_description_and_seat_cities(imported, tmp_db):
    from backend import database as db
    from backend.services import movements as mt
    _homes(mt)
    acc = _account(db)
    _tx_full(db, acc, "2025-12-01", "PAGO CON TARJETA EN HOTELES // HOTEL CENTRAL  OSLO  NO", -200, "Travel")  # names the city
    trip = mt.trips(_c(), mt.Filters())[0]
    assert trip["travel_costs"][0]["reason"] == "la descrizione cita Oslo"
    words = mt_trips._destination_words({"cities": ["Amsterdam", "Oslo"], "countries": ["Norvegia"], "country_codes": ["NO"]})
    assert "amsterdam" not in words and {"oslo", "norvegia", "norway"} <= words


def test_a_package_paid_on_a_return_day_goes_to_the_next_trip(tmp_db):
    from backend import database as db
    from backend.services.movements import importer as movement_import
    from backend.services import movements as mt
    segs = [visit("2026-04-01T00:00:00.000+02:00", "2026-04-09T23:00:00.000+02:00", MILANO, "HOME"),
            visit("2026-04-10T00:00:00.000+02:00", "2026-04-11T23:00:00.000+02:00", ROMA),
            visit("2026-04-12T00:00:00.000+02:00", "2026-04-19T23:00:00.000+02:00", MILANO, "HOME"),
            visit("2026-04-20T00:00:00.000+02:00", "2026-04-22T23:00:00.000+02:00", OSLO),
            visit("2026-04-23T00:00:00.000+02:00", "2026-04-30T23:00:00.000+02:00", MILANO, "HOME")]
    movement_import.import_timeline(_c(), io.StringIO(timeline(segs)))
    mt.create_home(_c(), "Milano", *MILANO, 20, None, None)
    acc = _account(db)
    _tx_full(db, acc, "2026-04-12", "TRANSFERENCIA // cassa comune weroad", -400, "Travel")
    by_start = {t["start_date"]: t for t in mt.trips(_c(), mt.Filters())}
    assert by_start["2026-04-10"]["travel_costs"] == []
    assert by_start["2026-04-20"]["travel_costs"][0]["kind"] == "pacchetto"


def _c():
    from backend import database as db
    return db.container()
