"""Trip flags: date ranges whose car km are not the user's own car (rental,
taxi, lifts), and suggestions for them."""
from __future__ import annotations

from collections import defaultdict
from typing import TYPE_CHECKING, Any

from backend import geo
from backend.services.movements.core import _days_between, _valid_range

if TYPE_CHECKING:
    from backend.container import Container

def list_trip_flags(c: Container) -> list[dict[str, Any]]:
    return c.movements.trip_flags()


def create_trip_flag(c: Container, start: str, end: str, note: str = "") -> dict[str, Any]:
    start, end = _valid_range(start, end)
    note = (note or "").strip()[:200]
    flag_id = c.movements.create_trip_flag(start, end, note, c.clock.now().isoformat())
    return {"id": flag_id, "start_date": start, "end_date": end, "note": note}


def update_trip_flag(c: Container, flag_id: int, start: str, end: str, note: str = "") -> dict[str, Any] | None:
    start, end = _valid_range(start, end)
    if not c.movements.update_trip_flag(flag_id, start, end, (note or "").strip()[:200]):
        return None
    return {"id": flag_id, "start_date": start, "end_date": end, "note": (note or "").strip()[:200]}


def delete_trip_flag(c: Container, flag_id: int) -> bool:
    return c.movements.delete_trip_flag(flag_id)


def _flag_ranges(repo, extra: list[tuple[str, str]] | None = None) -> list[tuple[str, str]]:
    return repo.flag_ranges() + (extra or [])


def _flagged(d: str, ranges: list[tuple[str, str]]) -> bool:
    return any(a <= d <= b for a, b in ranges)


def suggest_trip_flags(c: Container, min_km: float = 30.0, gap_days: int = 2) -> list[dict[str, Any]]:
    """Runs of days spent abroad with car km: likely rental cars, taxis or lifts.
    Suggestions only — never stored until the user confirms them."""
    repo = c.movements
    home = repo.home_country()
    if not home:
        return []
    abroad_days = repo.days_abroad(home)
    car_km: dict[str, float] = defaultdict(float)
    for r in repo.car_segments():
        car_km[r[0]] += r[1] / 1000
    existing = _flag_ranges(repo)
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
