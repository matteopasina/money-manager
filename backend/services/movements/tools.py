"""Movement tools for the chat and MCP: JSON-ready summaries without
coordinates (their output goes to a third-party LLM provider)."""
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from backend.services.movements.core import Filters
from backend.services.movements.flags import list_trip_flags, suggest_trip_flags
from backend.services.movements.fuel import fuel_report
from backend.services.movements.map import map_view
from backend.services.movements.travel import highlights, TRIP_CATEGORIES, trips

if TYPE_CHECKING:
    from backend.container import Container

def get_trips(c: Container, inputs: dict[str, Any]) -> dict:
    inputs = inputs or {}
    found = trips(c, Filters(date_from=inputs.get("date_from"), date_to=inputs.get("date_to")))
    return {"trips": found[: int(inputs.get("limit", 20))],
            "note": "spend = spese sul posto (" + ", ".join(TRIP_CATEGORIES) + ") + voli/alloggi/noleggi abbinati al viaggio "
                    "(travel_costs, ciascuno con il motivo dell'abbinamento); acquisti generici esclusi."}


def get_movement_highlights(c: Container, inputs: dict[str, Any]) -> dict:
    inputs = inputs or {}
    f = Filters(date_from=inputs.get("date_from"), date_to=inputs.get("date_to"))
    return highlights(c, f)


def _strip_coords(obj: Any) -> Any:
    if isinstance(obj, dict):
        return {k: _strip_coords(v) for k, v in obj.items()
                if k not in {"lat", "lon", "from", "to", "coords"} and not (k == "key" and str(v).startswith(("place:", "cell:")))}
    if isinstance(obj, list):
        return [_strip_coords(v) for v in obj]
    return obj


def get_movement_summary(c: Container, inputs: dict[str, Any]) -> dict:
    inputs = inputs or {}
    level = inputs.get("level") or "country"
    if level not in ("country", "region", "city"):
        return {"error": "level deve essere country, region o city"}
    f = Filters(date_from=inputs.get("date_from"), date_to=inputs.get("date_to"),
                modes=[m.upper() for m in inputs.get("modes") or []], category=inputs.get("category"))
    view = map_view(c, level, f)
    limit = int(inputs.get("limit", 20))
    result = {"level": level, "totals": view["totals"], "groups": view["bubbles"][:limit],
              "long_trips": view["arcs"][:limit],
              "note": "Spese collegate ai luoghi per giorno (luogo con più tempo trascorso), non per negozio."}
    return _strip_coords(result)


def get_fuel_report(c: Container, inputs: dict[str, Any]) -> dict:
    inputs = inputs or {}
    year = inputs.get("year")
    report = fuel_report(c, exclude_flags=bool(inputs.get("exclude_flags", True)), year=int(year) if year else None)
    return report


def get_trip_flag_suggestions(c: Container, inputs: dict[str, Any]) -> dict:
    return {"suggestions": suggest_trip_flags(c), "existing": list_trip_flags(c)}
