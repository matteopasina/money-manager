"""Offline reverse geocoding: point → (country, region, city).

Uses only the static files in backend/geodata/ (Natural Earth countries and
GeoNames cities15000) — no network calls, so movement coordinates never leave
the machine. When the dataset is missing, `locate` returns empty names and the
movement aggregations fall back to a coordinate grid.
"""
from __future__ import annotations

import gzip
import json
import math
from functools import lru_cache
from pathlib import Path
from typing import NamedTuple

from backend.infra import FileResourceLoader
from backend.ports import ResourceLoader

GEODATA = Path(__file__).parent / "geodata"
CITY_MAX_KM = 40.0          # beyond this a point is "outside" any listed city
_CELL = 1.0                 # degrees per spatial-index cell


class Place(NamedTuple):
    country: str            # ISO-3166 alpha-2, "" if unknown
    region: str
    city: str


class _City(NamedTuple):
    name: str
    lat: float
    lon: float
    country: str
    region: str
    population: int


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 6371.0 * 2 * math.asin(min(1.0, math.sqrt(a)))


def _cell(lat: float, lon: float) -> tuple[int, int]:
    return int(math.floor(lat / _CELL)), int(math.floor(lon / _CELL))


_resources: ResourceLoader = FileResourceLoader(GEODATA)


def use_resources(loader: ResourceLoader) -> None:
    """Swap where the dataset is read from (e.g. bundled assets on Workers)."""
    global _resources
    _resources = loader
    for cached in (_cities, countries_geojson, _country_polys):
        cached.cache_clear()


@lru_cache(maxsize=1)
def _cities() -> dict[tuple[int, int], list[_City]]:
    data = _resources.read_bytes("cities15000.tsv.gz")
    index: dict[tuple[int, int], list[_City]] = {}
    if data is None:
        return index
    lines = gzip.decompress(data).decode("utf-8").splitlines()
    for line in lines[1:]:
        name, lat, lon, cc, region, pop = line.split("\t")
        city = _City(name, float(lat), float(lon), cc, region, int(pop or 0))
        index.setdefault(_cell(city.lat, city.lon), []).append(city)
    return index


@lru_cache(maxsize=1)
def countries_geojson() -> dict:
    data = _resources.read_bytes("countries.geojson")
    if data is None:
        return {"type": "FeatureCollection", "features": []}
    return json.loads(data.decode("utf-8"))


@lru_cache(maxsize=1)
def _country_polys() -> list[tuple[str, tuple[float, float, float, float], list[list[list[list[float]]]]]]:
    """[(iso, bbox, [polygon[ring[point]]])] for point-in-polygon tests."""
    out = []
    for f in countries_geojson()["features"]:
        iso = f["properties"].get("iso") or ""
        if not iso or iso == "-99":
            continue
        geom = f["geometry"]
        polys = geom["coordinates"] if geom["type"] == "MultiPolygon" else [geom["coordinates"]]
        xs = [p[0] for poly in polys for p in poly[0]]
        ys = [p[1] for poly in polys for p in poly[0]]
        out.append((iso, (min(xs), min(ys), max(xs), max(ys)), polys))
    return out


@lru_cache(maxsize=1)
def country_names() -> dict[str, str]:
    return {f["properties"]["iso"]: f["properties"]["name"]
            for f in countries_geojson()["features"] if f["properties"].get("iso")}


def point_in_ring(lon: float, lat: float, ring: list[list[float]]) -> bool:
    inside = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i]
        xj, yj = ring[j]
        if (yi > lat) != (yj > lat) and lon < (xj - xi) * (lat - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def country_at(lat: float, lon: float) -> str:
    for iso, (x0, y0, x1, y1), polys in _country_polys():
        if not (x0 <= lon <= x1 and y0 <= lat <= y1):
            continue
        for poly in polys:
            if point_in_ring(lon, lat, poly[0]) and not any(point_in_ring(lon, lat, hole) for hole in poly[1:]):
                return iso
    return ""


def nearest_city(lat: float, lon: float, max_km: float = CITY_MAX_KM, country: str = "") -> _City | None:
    index = _cities()
    if not index:
        return None
    ci, cj = _cell(lat, lon)
    best, best_score = None, float("inf")
    for di in (-1, 0, 1):
        for dj in (-1, 0, 1):
            for c in index.get((ci + di, cj + dj), ()):
                if country and c.country != country:
                    continue
                d = haversine_km(lat, lon, c.lat, c.lon)
                if d > max_km:
                    continue
                # Big cities "pull" points from a wider radius than small towns,
                # so a point in a metropolis' outskirts still counts as that city.
                score = d - _reach_km(c.population)
                if score < best_score:
                    best, best_score = c, score
    return best


def _reach_km(population: int) -> float:
    return min(15.0, 3.0 * math.sqrt(max(population, 0) / 100_000))


@lru_cache(maxsize=200_000)
def _locate_rounded(lat: float, lon: float) -> Place:
    city = nearest_city(lat, lon)
    country = country_at(lat, lon)
    if city and (not country or city.country == country):
        return Place(city.country, city.region, city.name)
    if country:
        # Polygon says a different country than the nearest city (border areas,
        # coarse coastline): trust the polygon and use its nearest city.
        local = nearest_city(lat, lon, country=country)
        return Place(country, local.region, local.name) if local else Place(country, "", "")
    if city:  # coast/islands outside the simplified polygons
        return Place(city.country, city.region, city.name)
    return Place("", "", "")


def locate(lat: float | None, lon: float | None) -> Place:
    if lat is None or lon is None:
        return Place("", "", "")
    # ~1 km rounding: plenty for city level and makes the cache effective.
    return _locate_rounded(round(lat, 2), round(lon, 2))


def available() -> bool:
    return bool(_cities()) and bool(_country_polys())


def search_cities(query: str, limit: int = 8) -> list[dict]:
    """Case-insensitive prefix/substring search in the offline city list, biggest first."""
    q = query.strip().lower()
    if len(q) < 2:
        return []
    hits = [c for cell in _cities().values() for c in cell if q in c.name.lower()]
    hits.sort(key=lambda c: (not c.name.lower().startswith(q), -c.population))
    names = country_names()
    return [{"name": c.name, "region": c.region, "country": names.get(c.country, c.country),
             "lat": c.lat, "lon": c.lon} for c in hits[:limit]]


@lru_cache(maxsize=1)
def country_names_en() -> dict[str, str]:
    return {f["properties"]["iso"]: f["properties"].get("name_en") or f["properties"]["name"]
            for f in countries_geojson()["features"] if f["properties"].get("iso")}
