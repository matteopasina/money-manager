"""Spostamenti: movement history on a globe. Every GET returns aggregates.

Privacy: coordinates are never logged (main.py redacts query strings of
/api/movements in the access log) and never echoed in error messages.
"""
import io

from fastapi import APIRouter, File, HTTPException, Query, UploadFile
from pydantic import BaseModel, Field, field_validator

from backend.routers.deps import Ctr
from backend.services import movements as mt
from backend.services.movements import importer

router = APIRouter(prefix="/api/movements", tags=["movements"])


def _filters(date_from, date_to, modes, category, bbox=None, polygon=None) -> mt.Filters:
    try:
        return mt.Filters(
            date_from=date_from or None, date_to=date_to or None,
            modes=[m.strip().upper() for m in (modes or "").split(",") if m.strip()],
            category=category or None, bbox=mt.parse_bbox(bbox), polygon=polygon,
        )
    except ValueError as e:
        raise HTTPException(400, str(e))


@router.get("/status")
def status(c: Ctr):
    return mt.status(c)


@router.get("/highlights")
def highlights(c: Ctr, date_from: str | None = Query(None, alias="from"), date_to: str | None = Query(None, alias="to")):
    return mt.highlights(c, _filters(date_from, date_to, None, None))


@router.get("/trips")
def trips(c: Ctr, date_from: str | None = Query(None, alias="from"), date_to: str | None = Query(None, alias="to")):
    return mt.trips(c, _filters(date_from, date_to, None, None))


@router.get("/trips/{start}/{end}")
def trip(c: Ctr, start: str, end: str):
    try:
        return mt.trip_detail(c, start, end)
    except ValueError as e:
        raise HTTPException(400, str(e))


@router.get("/geo/cities")
def search_cities(q: str = Query(..., min_length=2, max_length=60)):
    """Public city list (GeoNames) to pick a home centre without external geocoding."""
    from backend import geo
    return geo.search_cities(q)


@router.get("/map")
def map_view(c: Ctr,
    zoom: float = Query(1.5, ge=0, le=24),
    level: str | None = None,
    bbox: str | None = None,
    date_from: str | None = Query(None, alias="from"),
    date_to: str | None = Query(None, alias="to"),
    modes: str | None = None,
    category: str | None = None,
    layers: str = "places,spending",
):
    lvl = level or mt.level_for_zoom(zoom)
    if lvl not in mt.LEVELS:
        raise HTTPException(400, "Livello non valido")
    f = _filters(date_from, date_to, modes, category, bbox if lvl != "country" else None)
    return mt.map_view(c, lvl, f, layers=[x for x in layers.split(",") if x])


@router.get("/detail")
def detail(c: Ctr, key: str, date_from: str | None = Query(None, alias="from"), date_to: str | None = Query(None, alias="to"),
           modes: str | None = None, category: str | None = None):
    try:
        return mt.group_detail(c, key, _filters(date_from, date_to, modes, category))
    except ValueError as e:
        raise HTTPException(400, str(e))


@router.get("/arc")
def arc(c: Ctr, key: str, date_from: str | None = Query(None, alias="from"), date_to: str | None = Query(None, alias="to"),
        modes: str | None = None, category: str | None = None):
    try:
        return mt.arc_detail(c, key, _filters(date_from, date_to, modes, category))
    except ValueError as e:
        raise HTTPException(400, str(e))


@router.get("/routes")
def routes(c: Ctr, date_from: str = Query(..., alias="from"), date_to: str = Query(..., alias="to"),
           modes: str | None = None, category: str | None = None):
    return mt.routes(c, _filters(date_from, date_to, modes, category))


class SelectionIn(BaseModel):
    polygon: list[list[float]] = Field(min_length=4, max_length=2000)
    date_from: str | None = None
    date_to: str | None = None
    modes: list[str] = []
    category: str | None = None

    @field_validator("polygon")
    @classmethod
    def _points(cls, v):
        if any(len(p) != 2 for p in v):
            raise ValueError("Ogni punto deve avere [lon, lat]")
        return v


@router.post("/selection")
def selection(c: Ctr, body: SelectionIn):
    # POST so the drawn area stays out of URLs and access logs.
    f = mt.Filters(date_from=body.date_from, date_to=body.date_to, modes=[m.upper() for m in body.modes],
                   category=body.category, polygon=body.polygon)
    return mt.selection(c, f)


@router.get("/geo/countries")
def countries():
    """Local country borders for the 'no background' mode (no external requests)."""
    from backend import geo
    return geo.countries_geojson()


# ── Import ────────────────────────────────────────────────────────────────────

@router.post("/import")
def import_timeline(c: Ctr, file: UploadFile = File(...)):
    text = io.TextIOWrapper(file.file, encoding="utf-8", errors="replace")
    try:
        return importer.import_timeline(c, text)
    except importer.TimelineFormatError as e:
        raise HTTPException(400, str(e))
    finally:
        text.detach()


# ── Place labels ──────────────────────────────────────────────────────────────

class PlaceLabelIn(BaseModel):
    lat: float
    lon: float
    label: str


@router.get("/places")
def list_places(c: Ctr):
    return mt.list_place_labels(c)


@router.put("/places")
def set_place(c: Ctr, body: PlaceLabelIn):
    try:
        return mt.set_place_label(c, body.lat, body.lon, body.label)
    except ValueError as e:
        raise HTTPException(400, str(e))


@router.delete("/places/{place_id}")
def delete_place(c: Ctr, place_id: int):
    if not mt.delete_place_label(c, place_id):
        raise HTTPException(404, "Etichetta non trovata")
    return {"ok": True}


# ── Trip flags ────────────────────────────────────────────────────────────────

class TripFlagIn(BaseModel):
    start_date: str
    end_date: str
    note: str = ""


@router.get("/trip-flags")
def list_flags(c: Ctr):
    return mt.list_trip_flags(c)


@router.get("/trip-flags/suggestions")
def flag_suggestions(c: Ctr):
    return mt.suggest_trip_flags(c)


@router.post("/trip-flags/preview")
def preview_flag(c: Ctr, body: TripFlagIn):
    try:
        return mt.preview_trip_flag(c, body.start_date, body.end_date)
    except ValueError as e:
        raise HTTPException(400, str(e))


@router.post("/trip-flags", status_code=201)
def create_flag(c: Ctr, body: TripFlagIn):
    try:
        return mt.create_trip_flag(c, body.start_date, body.end_date, body.note)
    except ValueError as e:
        raise HTTPException(400, str(e))


@router.put("/trip-flags/{flag_id}")
def update_flag(c: Ctr, flag_id: int, body: TripFlagIn):
    try:
        out = mt.update_trip_flag(c, flag_id, body.start_date, body.end_date, body.note)
    except ValueError as e:
        raise HTTPException(400, str(e))
    if out is None:
        raise HTTPException(404, "Intervallo non trovato")
    return out


@router.delete("/trip-flags/{flag_id}")
def delete_flag(c: Ctr, flag_id: int):
    if not mt.delete_trip_flag(c, flag_id):
        raise HTTPException(404, "Intervallo non trovato")
    return {"ok": True}


# ── Homes over time ───────────────────────────────────────────────────────────

class HomeIn(BaseModel):
    label: str
    lat: float
    lon: float
    radius_km: float = Field(30, gt=0, le=300)
    start_date: str | None = None
    end_date: str | None = None


@router.get("/homes")
def list_homes(c: Ctr):
    return mt.list_homes(c)


@router.post("/homes", status_code=201)
def create_home(c: Ctr, body: HomeIn):
    try:
        return mt.create_home(c, body.label, body.lat, body.lon, body.radius_km, body.start_date, body.end_date)
    except ValueError as e:
        raise HTTPException(400, str(e))


@router.put("/homes/{home_id}")
def update_home(c: Ctr, home_id: int, body: HomeIn):
    try:
        out = mt.update_home(c, home_id, body.label, body.lat, body.lon, body.radius_km, body.start_date, body.end_date)
    except ValueError as e:
        raise HTTPException(400, str(e))
    if out is None:
        raise HTTPException(404, "Casa non trovata")
    return out


@router.delete("/homes/{home_id}")
def delete_home(c: Ctr, home_id: int):
    if not mt.delete_home(c, home_id):
        raise HTTPException(404, "Casa non trovata")
    return {"ok": True}


# ── Fuel ──────────────────────────────────────────────────────────────────────

class FuelPriceIn(BaseModel):
    eur_per_litre: float = Field(gt=0, le=10)


@router.get("/fuel")
def fuel(c: Ctr, exclude_flags: bool = True, year: int | None = None):
    return mt.fuel_report(c, exclude_flags=exclude_flags, year=year)


@router.get("/fuel/prices")
def fuel_prices(c: Ctr):
    return mt.list_fuel_prices(c)


@router.put("/fuel/prices/{month}")
def set_fuel_price(c: Ctr, month: str, body: FuelPriceIn):
    try:
        return mt.set_fuel_price(c, month, body.eur_per_litre)
    except ValueError as e:
        raise HTTPException(400, str(e))
