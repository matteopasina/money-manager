"""Where home was over time; days farther than its radius from every active
home count as travel."""
from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from backend import geo
from backend.errors import InvalidInput
from backend.services.movements.core import _valid_range

if TYPE_CHECKING:
    from backend.container import Container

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


def _homes(repo) -> list[Home]:
    rows = repo.homes()
    if rows:
        return [Home(**r) for r in rows]
    # Nothing configured: the city with most time ever, 30 km around it, forever.
    h = _home(repo)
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


def list_homes(c: Container) -> list[dict[str, Any]]:
    return c.movements.homes()


def _valid_home(label: str, lat: float, lon: float, radius_km: float, start: str | None, end: str | None):
    label = (label or "").strip()
    if not label or len(label) > 60:
        raise InvalidInput("Nome della casa mancante o troppo lungo")
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        raise InvalidInput("Coordinate non valide")
    if not (0 < radius_km <= 300):
        raise InvalidInput("Il raggio deve essere tra 0 e 300 km")
    start = start or None
    end = end or None
    if start and end:
        start, end = _valid_range(start, end)
    else:
        for d in (start, end):
            if d:
                _valid_range(d, d)
    return label, lat, lon, radius_km, start, end


def create_home(c: Container, label: str, lat: float, lon: float, radius_km: float = 30, start: str | None = None, end: str | None = None) -> dict:
    vals = _valid_home(label, lat, lon, radius_km, start, end)
    return {"id": c.movements.create_home(vals), "label": vals[0], "lat": vals[1], "lon": vals[2], "radius_km": vals[3],
            "start_date": vals[4], "end_date": vals[5]}


def update_home(c: Container, home_id: int, label: str, lat: float, lon: float, radius_km: float, start: str | None, end: str | None) -> dict | None:
    vals = _valid_home(label, lat, lon, radius_km, start, end)
    if not c.movements.update_home(home_id, vals):
        return None
    return {"id": home_id, "label": vals[0], "lat": vals[1], "lon": vals[2], "radius_km": vals[3], "start_date": vals[4], "end_date": vals[5]}


def delete_home(c: Container, home_id: int) -> bool:
    return c.movements.delete_home(home_id)


def _home(repo) -> dict[str, Any]:
    """Home country/city (most time ever spent) and its time-weighted centre."""
    row = repo.most_visited_city()
    return dict(row) if row else {"country": repo.home_country(), "region": "", "city": "", "lat": None, "lon": None}
