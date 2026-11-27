"""Fuel reconciliation: monthly car km (Timeline) against fuel spending and
the national average price."""
from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any

from backend.services.movements.core import _valid_range
from backend.services.movements.flags import _flag_ranges, _flagged
from backend.errors import InvalidInput

if TYPE_CHECKING:
    from backend.container import Container

CONSUMPTION_RANGE = (4.0, 9.0)       # plausible l/100 km for a private car


ABROAD_UNRELIABLE_SHARE = 0.2        # >20% of a month's car km abroad → price estimate weak


# Fuel purchases: Transport transactions whose description matches a fuel
# brand / station keyword, minus bar/café lookalikes at service areas.
FUEL_PATTERN = re.compile(
    r"carburant|gasoliner|gasolinera|stazione di servizio|\beni\b|\bagip\b|repsol|"
    r"(^|\s)e\.\s?s\.|\besso\b|\bq8\b|tamoil",
    re.IGNORECASE,
)


FUEL_EXCLUDE = re.compile(r"\bbar\b|bep'?s|caff[eè]|ristor|autogrill", re.IGNORECASE)


FUEL_CATEGORY = "Transport"


def is_fuel_purchase(description: str) -> bool:
    return bool(FUEL_PATTERN.search(description or "")) and not FUEL_EXCLUDE.search(description or "")


def list_fuel_prices(c: Container) -> list[dict[str, Any]]:
    return c.movements.fuel_prices()


def set_fuel_price(c: Container, month: str, eur_per_litre: float) -> dict[str, Any]:
    if not re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", month or ""):
        raise InvalidInput("Mese non valido (formato AAAA-MM)")
    if not eur_per_litre or eur_per_litre <= 0 or eur_per_litre > 10:
        raise InvalidInput("Il prezzo deve essere maggiore di 0 €/l")
    c.movements.set_fuel_price(month, eur_per_litre)
    return {"month": month, "eur_per_litre": eur_per_litre}


def fuel_report(c: Container, exclude_flags: bool = True, year: int | None = None,
                extra_flags: list[tuple[str, str]] | None = None) -> dict[str, Any]:
    """Monthly reconciliation of car km (Timeline) against fuel spending."""
    repo = c.movements
    ranges = _flag_ranges(repo, extra_flags) if exclude_flags else []
    home = repo.home_country()
    prices = {r["month"]: r["eur_per_litre"] for r in repo.fuel_prices()}
    months: dict[str, dict[str, Any]] = {}

    def m(key: str) -> dict[str, Any]:
        return months.setdefault(key, {"month": key, "km": 0.0, "km_abroad": 0.0, "km_excluded": 0.0,
                                       "spend": 0.0, "refunds": 0.0, "fills": 0, "spend_excluded": 0.0})

    for r in repo.car_segments():
        km = r["distance_m"] / 1000
        row = m(r["start_date"][:7])
        if _flagged(r["start_date"], ranges):
            row["km_excluded"] += km
            continue
        row["km"] += km
        if home and r["start_country"] and r["start_country"] != home:
            row["km_abroad"] += km
    for r in repo.category_purchases(FUEL_CATEGORY):
        if not is_fuel_purchase(r["description"]):
            continue
        row = m(r["date"][:7])
        if _flagged(r["date"], ranges):
            row["spend_excluded"] += -r["amount"]
            continue
        if r["amount"] < 0:
            row["spend"] += -r["amount"]
            row["fills"] += 1
        else:
            row["refunds"] += r["amount"]

    lo, hi = CONSUMPTION_RANGE
    rows = []
    for key in sorted(months):
        if year and not key.startswith(str(year)):
            continue
        r = months[key]
        net = r["spend"] - r["refunds"]
        price = prices.get(key)
        litres = net / price if price and net > 0 else None
        l100 = litres / r["km"] * 100 if litres and r["km"] >= 1 else None
        eur100 = net / r["km"] * 100 if net > 0 and r["km"] >= 1 else None
        checks = []
        if l100 is not None and not (lo <= l100 <= hi):
            checks.append("consumo fuori 4–9 l/100 km")
        if r["km"] >= 50 and r["fills"] == 0:
            checks.append("km senza rifornimenti")
        if net > 0 and r["km"] < 1:
            checks.append("rifornimenti senza km")
        if net > 0 and not price:
            checks.append("prezzo del mese mancante")
        abroad_share = r["km_abroad"] / r["km"] if r["km"] else 0.0
        rows.append({
            "month": key, "km": round(r["km"], 1), "km_excluded": round(r["km_excluded"], 1),
            "km_abroad": round(r["km_abroad"], 1), "spend": round(r["spend"], 2), "refunds": round(r["refunds"], 2),
            "net_spend": round(net, 2), "spend_excluded": round(r["spend_excluded"], 2), "fills": r["fills"],
            "eur_per_litre": price, "litres": round(litres, 1) if litres else None,
            "l_per_100km": round(l100, 2) if l100 else None, "eur_per_100km": round(eur100, 2) if eur100 else None,
            "checks": checks, "check": bool(checks),
            "reliable": abroad_share <= ABROAD_UNRELIABLE_SHARE,
        })
    years: dict[str, dict[str, Any]] = {}
    for r in rows:
        y = years.setdefault(r["month"][:4], {"year": r["month"][:4], "km": 0.0, "net_spend": 0.0, "litres": 0.0,
                                              "fills": 0, "months_to_check": 0})
        y["km"] += r["km"]
        y["net_spend"] += r["net_spend"]
        y["litres"] += r["litres"] or 0
        y["fills"] += r["fills"]
        y["months_to_check"] += int(r["check"])
    for y in years.values():
        y["l_per_100km"] = round(y["litres"] / y["km"] * 100, 2) if y["km"] >= 1 and y["litres"] else None
        y["eur_per_100km"] = round(y["net_spend"] / y["km"] * 100, 2) if y["km"] >= 1 and y["net_spend"] > 0 else None
        y["km"], y["net_spend"], y["litres"] = round(y["km"], 1), round(y["net_spend"], 2), round(y["litres"], 1)
    return {"months": rows, "years": sorted(years.values(), key=lambda y: y["year"], reverse=True),
            "exclude_flags": exclude_flags, "consumption_range": list(CONSUMPTION_RANGE)}


def preview_trip_flag(c: Container, start: str, end: str) -> dict[str, Any]:
    """How fuel totals change if [start, end] were flagged as not-my-car."""
    start, end = _valid_range(start, end)
    before = fuel_report(c, exclude_flags=True)
    after = fuel_report(c, exclude_flags=True, extra_flags=[(start, end)])
    b = {r["month"]: r for r in before["months"]}
    changed = []
    for r in after["months"]:
        old = b.get(r["month"])
        if old and (old["km"] != r["km"] or old["net_spend"] != r["net_spend"]):
            changed.append({"month": r["month"], "km_before": old["km"], "km_after": r["km"],
                            "spend_before": old["net_spend"], "spend_after": r["net_spend"],
                            "l_per_100km_before": old["l_per_100km"], "l_per_100km_after": r["l_per_100km"]})
    total = lambda rep, k: round(sum(r[k] for r in rep["months"]), 1)   # noqa: E731
    return {"start_date": start, "end_date": end,
            "km_before": total(before, "km"), "km_after": total(after, "km"),
            "spend_before": total(before, "net_spend"), "spend_after": total(after, "net_spend"),
            "months": changed}
