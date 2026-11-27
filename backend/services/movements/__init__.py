"""Movement ("Spostamenti") domain logic shared by the API, the AI chat and MCP.

Everything here returns *aggregated* data: groups by country / region / city /
~100 m place (or a coordinate grid when the offline geo dataset is missing),
never thousands of raw points. The assistant-facing tools (tools.py) go
one step further and strip coordinates entirely, since the chat sends
tool output to a third-party LLM provider.

Spending is linked to places *per day*: transactions only carry a date, so each
one is assigned to the place where the user spent most of that day
(`movement_days`). It is an estimate, not the shop's location.
"""
from backend.services.movements.core import (
    LEVELS,
    Filters,
    group_key,
    is_place_spending,
    level_for_zoom,
    level_of_key,
    parse_bbox,
)
from backend.services.movements.flags import (
    create_trip_flag,
    delete_trip_flag,
    list_trip_flags,
    suggest_trip_flags,
    update_trip_flag,
)
from backend.services.movements.fuel import fuel_report, is_fuel_purchase, list_fuel_prices, preview_trip_flag, set_fuel_price
from backend.services.movements.homes import create_home, delete_home, list_homes, update_home
from backend.services.movements.map import arc_detail, group_detail, map_view, routes, selection, status
from backend.services.movements.places import delete_place_label, list_place_labels, set_place_label
from backend.services.movements.travel import highlights, trip_detail, trips

__all__ = [
    "LEVELS", "Filters", "group_key", "is_place_spending", "level_for_zoom", "level_of_key", "parse_bbox",
    "create_trip_flag", "delete_trip_flag", "list_trip_flags", "suggest_trip_flags", "update_trip_flag",
    "fuel_report", "is_fuel_purchase", "list_fuel_prices", "preview_trip_flag", "set_fuel_price",
    "create_home", "delete_home", "list_homes", "update_home",
    "arc_detail", "group_detail", "map_view", "routes", "selection", "status",
    "delete_place_label", "list_place_labels", "set_place_label",
    "highlights", "trip_detail", "trips",
]
