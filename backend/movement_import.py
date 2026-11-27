"""Import Google Timeline (on-device export) into the movement tables.

The export is large (tens of MB) and mostly `timelinePath`/`rawSignals`
noise, so it is streamed element by element: only `semanticSegments` entries
with an `activity` or `visit` are kept, everything else is counted as
discarded. Re-importing the same file is a no-op (INSERT OR IGNORE on natural
keys), like the bank imports.

Privacy: coordinates are never logged or put in error messages.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import IO, Iterator

from backend import database as db
from backend import geo

_KEY_RE = re.compile(r'"semanticSegments"\s*:\s*\[')
_WS = " \t\r\n"


class TimelineFormatError(ValueError):
    pass


def iter_semantic_segments(fh: IO[str], chunk_size: int = 1 << 20) -> Iterator[dict]:
    """Yield each object of the top-level `semanticSegments` array, reading the
    file incrementally. Stops as soon as the array closes, so `rawSignals` and
    `userLocationProfile` are never parsed."""
    decoder = json.JSONDecoder()
    buf = ""
    eof = False

    def more() -> bool:
        nonlocal buf, eof
        if eof:
            return False
        data = fh.read(chunk_size)
        if not data:
            eof = True
            return False
        buf += data
        return True

    # Find the array start (the key may be split across chunks).
    while True:
        m = _KEY_RE.search(buf)
        if m:
            buf = buf[m.end():]
            break
        if not more():
            raise TimelineFormatError("Il file non contiene 'semanticSegments': non è un export della Timeline di Google.")
        if len(buf) > 4 * chunk_size and not m:
            buf = buf[-64:]

    pos = 0
    while True:
        while True:
            while pos < len(buf) and buf[pos] in _WS + ",":
                pos += 1
            if pos < len(buf):
                break
            buf, pos = "", 0
            if not more():
                raise TimelineFormatError("File troncato: l'array 'semanticSegments' non si chiude.")
        if buf[pos] == "]":
            return
        try:
            obj, end = decoder.raw_decode(buf, pos)
        except json.JSONDecodeError:
            if not more():
                raise TimelineFormatError("JSON non valido dentro 'semanticSegments'.") from None
            continue
        yield obj
        pos = end
        if pos > chunk_size:
            buf, pos = buf[pos:], 0


def parse_latlng(value) -> tuple[float, float] | None:
    """'12.3°, 45.6°' → (12.3, 45.6). Also accepts 'geo:12.3,45.6'."""
    if not isinstance(value, str):
        return None
    s = value.replace("geo:", "").replace("°", "")
    parts = [p.strip() for p in s.split(",")]
    if len(parts) != 2:
        return None
    try:
        lat, lon = float(parts[0]), float(parts[1])
    except ValueError:
        return None
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        return None
    return lat, lon


def _dt(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


@dataclass
class ImportStats:
    read: int = 0
    imported_segments: int = 0
    imported_visits: int = 0
    duplicates: int = 0
    discarded: int = 0
    errors: int = 0
    corrected: int = 0
    reasons: dict = field(default_factory=dict)

    def skip(self, reason: str) -> None:
        self.discarded += 1
        self.reasons[reason] = self.reasons.get(reason, 0) + 1

    def as_dict(self) -> dict:
        return {
            "read": self.read,
            "imported": self.imported_segments + self.imported_visits,
            "imported_segments": self.imported_segments,
            "imported_visits": self.imported_visits,
            "duplicates": self.duplicates,
            "corrected_distances": self.corrected,
            "discarded": self.discarded,
            "discarded_reasons": self.reasons,
        }


# Top plausible average speed per mode (km/h). Google sometimes reports absurd
# distanceMeters (thousands of km between two nearby points); those are replaced.
_MAX_KMH = {"WALKING": 12, "RUNNING": 25, "CYCLING": 60, "IN_BUS": 140, "IN_TRAM": 80, "IN_SUBWAY": 110,
            "IN_TRAIN": 360, "IN_FERRY": 80, "SAILING": 40, "SKIING": 120, "FLYING": 1100}
_DEFAULT_MAX_KMH = 220
_ROAD_FACTOR = 1.3   # road distance vs straight line, for the replacement estimate


def plausible_distance_m(mode: str, reported_m: float, straight_m: float, duration_s: int) -> float:
    """The reported distance if believable, else a straight-line based estimate."""
    max_kmh = _MAX_KMH.get(mode, _DEFAULT_MAX_KMH)
    hours = max(duration_s, 60) / 3600
    # Only speed is checked: loops (start == end) legitimately cover long distances.
    if reported_m / 1000 / hours <= max_kmh:
        return reported_m
    estimate = straight_m * (1.0 if mode == "FLYING" else _ROAD_FACTOR)
    return min(estimate, max_kmh * hours * 1000)


def sanitize_distances(conn) -> int:
    """Fix implausible distances already stored (idempotent). Returns rows changed."""
    changed = []
    for r in conn.execute("SELECT id, type, distance_m, duration_s, start_lat, start_lon, end_lat, end_lon FROM movement_segments"):
        straight = geo.haversine_km(r["start_lat"], r["start_lon"], r["end_lat"], r["end_lon"]) * 1000
        fixed = plausible_distance_m(r["type"], r["distance_m"], straight, r["duration_s"])
        if abs(fixed - r["distance_m"]) > 1:
            changed.append((fixed, r["id"]))
    conn.executemany("UPDATE movement_segments SET distance_m = ? WHERE id = ?", changed)
    return len(changed)


def _segment_row(seg: dict, stats: ImportStats):
    try:
        start, end = _dt(seg["startTime"]), _dt(seg["endTime"])
    except (KeyError, TypeError, ValueError):
        stats.skip("orari mancanti")
        return None
    duration = max(0, int((end - start).total_seconds()))
    common = (seg["startTime"], seg["endTime"], seg["startTime"][:10], duration)

    if "activity" in seg:
        act = seg["activity"] or {}
        a = parse_latlng((act.get("start") or {}).get("latLng"))
        b = parse_latlng((act.get("end") or {}).get("latLng"))
        mode = ((act.get("topCandidate") or {}).get("type") or "UNKNOWN").upper()
        if not a or not b:
            stats.skip("attività senza coordinate")
            return None
        straight = geo.haversine_km(*a, *b) * 1000
        distance = act.get("distanceMeters")
        if not isinstance(distance, (int, float)) or distance < 0:
            distance = straight
        fixed = plausible_distance_m(mode, float(distance), straight, duration)
        if fixed != distance:
            stats.corrected += 1
        distance = fixed
        pa, pb = geo.locate(*a), geo.locate(*b)
        return ("segment", common + (mode, float(distance), a[0], a[1], b[0], b[1], *pa, *pb))

    if "visit" in seg:
        visit = seg["visit"] or {}
        if int(visit.get("hierarchyLevel") or 0) > 0:
            # Nested sub-visit inside a parent visit: counting it would double the time.
            stats.skip("visita annidata")
            return None
        cand = visit.get("topCandidate") or {}
        p = parse_latlng((cand.get("placeLocation") or {}).get("latLng"))
        if not p:
            stats.skip("visita senza coordinate")
            return None
        semantic = (cand.get("semanticType") or "UNKNOWN").upper()
        return ("visit", common + (p[0], p[1], semantic, *geo.locate(*p)))

    stats.skip("timelinePath / altro")
    return None


_SEG_SQL = """INSERT OR IGNORE INTO movement_segments
    (start_time, end_time, start_date, duration_s, type, distance_m,
     start_lat, start_lon, end_lat, end_lon,
     start_country, start_region, start_city, end_country, end_region, end_city)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"""
_VISIT_SQL = """INSERT OR IGNORE INTO movement_visits
    (start_time, end_time, start_date, duration_s, lat, lon, semantic_type, country, region, city)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"""


def import_timeline(fh: IO[str], batch_size: int = 2000) -> dict:
    """Stream-import a Timeline export. Returns read/imported/discarded counts."""
    stats = ImportStats()
    segs: list[tuple] = []
    visits: list[tuple] = []

    with db.get_connection() as conn:
        def flush():
            for sql, rows, attr in ((_SEG_SQL, segs, "imported_segments"), (_VISIT_SQL, visits, "imported_visits")):
                if not rows:
                    continue
                before = conn.total_changes
                conn.executemany(sql, rows)
                inserted = conn.total_changes - before
                setattr(stats, attr, getattr(stats, attr) + inserted)
                stats.duplicates += len(rows) - inserted
                rows.clear()

        for seg in iter_semantic_segments(fh):
            stats.read += 1
            if not isinstance(seg, dict):
                stats.skip("elemento non valido")
                continue
            row = _segment_row(seg, stats)
            if row is None:
                continue
            (segs if row[0] == "segment" else visits).append(row[1])
            if len(segs) + len(visits) >= batch_size:
                flush()
        flush()
        sanitize_distances(conn)   # also repairs rows imported before this check existed
        rebuild_days(conn)
    return stats.as_dict()


def _split_by_day(start: datetime, end: datetime) -> Iterator[tuple[str, float]]:
    """(local date, seconds) pieces of an interval, using its own local clock."""
    start, end = start.replace(tzinfo=None), end.replace(tzinfo=None)
    cur = start
    while cur < end:
        nxt = min(end, datetime(cur.year, cur.month, cur.day) + timedelta(days=1))
        yield cur.strftime("%Y-%m-%d"), (nxt - cur).total_seconds()
        cur = nxt


def rebuild_days(conn) -> None:
    """Recompute `movement_days`: for each local date, the place (≈100 m
    cluster) where most time was spent. Spending is linked to places through
    this table because transactions only carry a date."""
    per_day: dict[str, dict[tuple[float, float], list]] = {}
    for r in conn.execute("SELECT start_time, end_time, lat, lon, country, region, city FROM movement_visits"):
        key = (round(r["lat"], 3), round(r["lon"], 3))
        for day, secs in _split_by_day(_dt(r["start_time"]), _dt(r["end_time"])):
            slot = per_day.setdefault(day, {}).setdefault(key, [0.0, r["country"], r["region"], r["city"]])
            slot[0] += secs
    rows = []
    for day, places in per_day.items():
        (lat, lon), (secs, country, region, city) = max(places.items(), key=lambda kv: kv[1][0])
        rows.append((day, lat, lon, country, region, city, int(secs)))
    conn.execute("DELETE FROM movement_days")
    conn.executemany(
        "INSERT INTO movement_days (date, lat, lon, country, region, city, seconds) VALUES (?, ?, ?, ?, ?, ?, ?)",
        rows,
    )
