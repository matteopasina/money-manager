"""User labels (Casa, Ufficio…) on ~100 m places."""
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from backend.errors import InvalidInput

if TYPE_CHECKING:
    from backend.container import Container

def set_place_label(c: Container, lat: float, lon: float, label: str) -> dict[str, Any]:
    label = (label or "").strip()
    if not label:
        raise InvalidInput("L'etichetta non può essere vuota")
    if len(label) > 60:
        raise InvalidInput("Etichetta troppo lunga (max 60 caratteri)")
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        raise InvalidInput("Coordinate non valide")
    lat, lon = round(lat, 3), round(lon, 3)
    return {"id": c.movements.set_place_label(lat, lon, label), "label": label}


def delete_place_label(c: Container, place_id: int) -> bool:
    return c.movements.delete_place_label(place_id)


def list_place_labels(c: Container) -> list[dict[str, Any]]:
    return [{"id": r["id"], "label": r["label"], "key": f"place:{r['lat']:.3f},{r['lon']:.3f}"}
            for r in c.movements.place_labels(order_by_label=True)]
