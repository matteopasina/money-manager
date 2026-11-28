"""Location history (movement_*), place labels, homes, trip flags, fuel prices.

Rows from here carry raw coordinates: they must never leave the movement
services unaggregated (see services/movements/)."""
from __future__ import annotations

from contextlib import contextmanager

from backend.db.connection import Database

# The day a purchase happened. Banks book card payments days later (BBVA's
# `date` is the posting date, `value_date` the purchase); Revolut does the
# opposite. The earlier of the two, if within 10 days, is the real day.
PURCHASE_DAY_SQL = ("(CASE WHEN t.value_date IS NOT NULL AND t.value_date <> '' AND t.value_date < t.date "
                    "AND julianday(t.date) - julianday(t.value_date) <= 10 THEN t.value_date ELSE t.date END)")
CAR = "IN_PASSENGER_VEHICLE"
_HOME_COLUMNS = "id, label, lat, lon, radius_km, start_date, end_date"


def _date_range(column: str, date_from: str | None, date_to: str | None) -> tuple[str, list]:
    clauses, params = [], []
    if date_from:
        clauses.append(f"{column} >= ?")
        params.append(date_from)
    if date_to:
        clauses.append(f"{column} <= ?")
        params.append(date_to)
    return (" AND ".join(clauses) or "1=1"), params


class MovementRepository:
    def __init__(self, db: Database):
        self.db = db

    def _all(self, sql: str, params=()) -> list:
        with self.db.connect() as conn:
            return conn.execute(sql, params).fetchall()

    def _one(self, sql: str, params=()):
        with self.db.connect() as conn:
            return conn.execute(sql, params).fetchone()

    def _write(self, sql: str, params=()):
        with self.db.connect() as conn:
            return conn.execute(sql, params)

    # ── Raw history (filtered by date only; area filters happen in Python) ─────

    def visits(self, date_from=None, date_to=None) -> list:
        where, params = _date_range("start_date", date_from, date_to)
        return self._all("SELECT start_date, start_time, end_time, duration_s, lat, lon, semantic_type, country, region, city "
                         f"FROM movement_visits WHERE {where}", params)

    def segments(self, date_from=None, date_to=None, modes=()) -> list:
        where, params = _date_range("start_date", date_from, date_to)
        if modes:
            where += f" AND type IN ({','.join('?' * len(modes))})"
            params += list(modes)
        return self._all(f"SELECT * FROM movement_segments WHERE {where}", params)

    def _in_spans(self, select: str, table: str, spans: list[tuple[str, str]]) -> list:
        """Rows whose start_date falls in any of `spans` (sorted, non-overlapping),
        in (start_date, rowid) order: the order one range query per span returns.
        Chunked to stay under D1's 100 bound parameters per statement."""
        out: list = []
        for i in range(0, len(spans), 45):
            chunk = spans[i:i + 45]
            where = " OR ".join("(start_date >= ? AND start_date <= ?)" for _ in chunk)
            out += self._all(f"SELECT {select} FROM {table} WHERE {where} ORDER BY start_date, rowid",
                             [d for span in chunk for d in span])
        return out

    def visits_in(self, spans: list[tuple[str, str]]) -> list:
        return self._in_spans("start_date, start_time, end_time, duration_s, lat, lon, semantic_type, country, region, city",
                              "movement_visits", spans)

    def segments_in(self, spans: list[tuple[str, str]]) -> list:
        return self._in_spans("*", "movement_segments", spans)

    def days(self, date_from=None, date_to=None) -> list:
        where, params = _date_range("date", date_from, date_to)
        return self._all(f"SELECT date, lat, lon, country FROM movement_days WHERE {where} ORDER BY date", params)

    def expenses(self, date_from=None, date_to=None) -> list:
        """Spending dated on the purchase day, joined to that day's main place."""
        where, params = _date_range(PURCHASE_DAY_SQL, date_from, date_to)
        return self._all(
            f"""SELECT t.id, {PURCHASE_DAY_SQL} AS date, t.date AS booked_date, t.description,
                       COALESCE(t.amount_base, t.amount) AS amount,
                       COALESCE(NULLIF(t.category, ''), 'Uncategorized') AS category, a.name AS account,
                       d.lat, d.lon, d.country, d.region, d.city
                FROM transactions t
                JOIN accounts a ON a.id = t.account_id
                LEFT JOIN movement_days d ON d.date = {PURCHASE_DAY_SQL}
                WHERE {where} AND COALESCE(t.amount_base, t.amount) < 0""", params)

    def spending_days(self, category: str, date_from=None, date_to=None) -> set[str]:
        where, params = _date_range(PURCHASE_DAY_SQL, date_from, date_to)
        return {r[0] for r in self._all(
            f"SELECT DISTINCT {PURCHASE_DAY_SQL} FROM transactions t WHERE {where} "
            f"AND COALESCE(NULLIF(t.category, ''), 'Uncategorized') = ? AND COALESCE(t.amount_base, t.amount) < 0",
            params + [category])}

    def not_spending_categories(self) -> set[str]:
        return {r[0] for r in self._all("SELECT name FROM categories WHERE is_transfer = 1 OR is_income = 1")}

    def category_colors(self) -> dict[str, str]:
        return {r["name"]: r["color"] for r in self._all("SELECT name, color FROM categories")}

    def status(self) -> dict:
        with self.db.connect() as conn:
            return {
                "segments": conn.execute("SELECT COUNT(*) n, MIN(start_date) a, MAX(start_date) b FROM movement_segments").fetchone(),
                "visits": conn.execute("SELECT COUNT(*) n, MIN(start_date) a, MAX(start_date) b FROM movement_visits").fetchone(),
                "modes": [r[0] for r in conn.execute("SELECT DISTINCT type FROM movement_segments ORDER BY type")],
                "transactions": conn.execute("SELECT MIN(date), MAX(date) FROM transactions").fetchone(),
            }

    def home_country(self) -> str:
        row = self._one("SELECT country FROM movement_visits WHERE country <> '' GROUP BY country "
                        "ORDER BY SUM(duration_s) DESC LIMIT 1")
        return row[0] if row else ""

    def most_visited_city(self):
        """The city with most time ever spent, and its time-weighted centre."""
        return self._one(
            "SELECT country, region, city, SUM(duration_s * lat) / SUM(duration_s) lat, SUM(duration_s * lon) / SUM(duration_s) lon "
            "FROM movement_visits WHERE city <> '' AND duration_s > 0 GROUP BY country, region, city "
            "ORDER BY SUM(duration_s) DESC LIMIT 1")

    def first_seen_countries(self) -> dict[str, str]:
        return {r[0]: r[1] for r in self._all(
            "SELECT country, MIN(start_date) FROM movement_visits WHERE country <> '' GROUP BY country")}

    def days_abroad(self, home: str) -> dict[str, str]:
        return {r["date"]: r["country"] for r in self._all(
            "SELECT date, country FROM movement_days WHERE country <> '' AND country <> ?", (home,))}

    def car_segments(self) -> list:
        return self._all("SELECT start_date, distance_m, start_country FROM movement_segments WHERE type = ?", (CAR,))

    def category_purchases(self, category: str) -> list:
        return self._all(f"SELECT {PURCHASE_DAY_SQL} date, t.description, COALESCE(t.amount_base, t.amount) amount "
                         "FROM transactions t WHERE t.category = ?", (category,))

    # ── Place labels ───────────────────────────────────────────────────────────

    def place_labels(self, order_by_label: bool = False) -> list:
        return self._all("SELECT id, lat, lon, label FROM movement_places" + (" ORDER BY label" if order_by_label else ""))

    def place_label_at(self, lat: float, lon: float):
        return self._one("SELECT id, label FROM movement_places WHERE lat = ? AND lon = ?", (lat, lon))

    def set_place_label(self, lat: float, lon: float, label: str) -> int:
        with self.db.connect() as conn:
            conn.execute("INSERT INTO movement_places (lat, lon, label) VALUES (?, ?, ?) "
                         "ON CONFLICT(lat, lon) DO UPDATE SET label = excluded.label", (lat, lon, label))
            return conn.execute("SELECT id FROM movement_places WHERE lat = ? AND lon = ?", (lat, lon)).fetchone()["id"]

    def delete_place_label(self, place_id: int) -> bool:
        return self._write("DELETE FROM movement_places WHERE id = ?", (place_id,)).rowcount > 0

    # ── Trip flags ─────────────────────────────────────────────────────────────

    def trip_flags(self) -> list[dict]:
        return [dict(r) for r in self._all("SELECT id, start_date, end_date, note FROM trip_flags ORDER BY start_date DESC")]

    def flag_ranges(self) -> list[tuple[str, str]]:
        return [(r[0], r[1]) for r in self._all("SELECT start_date, end_date FROM trip_flags")]

    def create_trip_flag(self, start: str, end: str, note: str, created_at: str) -> int:
        return self._write("INSERT INTO trip_flags (start_date, end_date, note, created_at) VALUES (?, ?, ?, ?)",
                           (start, end, note, created_at)).lastrowid

    def update_trip_flag(self, flag_id: int, start: str, end: str, note: str) -> bool:
        return self._write("UPDATE trip_flags SET start_date = ?, end_date = ?, note = ? WHERE id = ?",
                           (start, end, note, flag_id)).rowcount > 0

    def delete_trip_flag(self, flag_id: int) -> bool:
        return self._write("DELETE FROM trip_flags WHERE id = ?", (flag_id,)).rowcount > 0

    # ── Fuel prices ────────────────────────────────────────────────────────────

    def fuel_prices(self) -> list[dict]:
        return [dict(r) for r in self._all("SELECT month, eur_per_litre FROM fuel_prices ORDER BY month DESC")]

    def set_fuel_price(self, month: str, eur_per_litre: float) -> None:
        self._write("INSERT INTO fuel_prices (month, eur_per_litre) VALUES (?, ?) "
                    "ON CONFLICT(month) DO UPDATE SET eur_per_litre = excluded.eur_per_litre", (month, eur_per_litre))

    # ── Homes over time ────────────────────────────────────────────────────────

    def homes(self) -> list[dict]:
        return [dict(r) for r in self._all(f"SELECT {_HOME_COLUMNS} FROM movement_homes ORDER BY start_date")]

    def create_home(self, values: tuple) -> int:
        return self._write("INSERT INTO movement_homes (label, lat, lon, radius_km, start_date, end_date) "
                           "VALUES (?, ?, ?, ?, ?, ?)", values).lastrowid

    def update_home(self, home_id: int, values: tuple) -> bool:
        return self._write("UPDATE movement_homes SET label=?, lat=?, lon=?, radius_km=?, start_date=?, end_date=? WHERE id=?",
                           (*values, home_id)).rowcount > 0

    def delete_home(self, home_id: int) -> bool:
        return self._write("DELETE FROM movement_homes WHERE id = ?", (home_id,)).rowcount > 0

    @contextmanager
    def importing(self):
        """A TimelineWriter on one connection, committed when the block ends."""
        with self.db.connect() as conn:
            yield TimelineWriter(conn)


_SEGMENT_INSERT = """INSERT OR IGNORE INTO movement_segments
    (start_time, end_time, start_date, duration_s, type, distance_m,
     start_lat, start_lon, end_lat, end_lon,
     start_country, start_region, start_city, end_country, end_region, end_city)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"""
_VISIT_INSERT = """INSERT OR IGNORE INTO movement_visits
    (start_time, end_time, start_date, duration_s, lat, lon, semantic_type, country, region, city)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"""


class TimelineWriter:
    """One import as a single transaction: everything or nothing is stored."""

    def __init__(self, conn):
        self.conn = conn

    def _insert(self, sql: str, rows: list[tuple]) -> int:
        before = self.conn.total_changes
        self.conn.executemany(sql, rows)
        return self.conn.total_changes - before

    def add_segments(self, rows: list[tuple]) -> int:
        """Returns how many were new (re-imports are ignored on natural keys)."""
        return self._insert(_SEGMENT_INSERT, rows)

    def add_visits(self, rows: list[tuple]) -> int:
        return self._insert(_VISIT_INSERT, rows)

    def segment_geometry(self) -> list:
        return self.conn.execute(
            "SELECT id, type, distance_m, duration_s, start_lat, start_lon, end_lat, end_lon FROM movement_segments").fetchall()

    def set_distances(self, changed: list[tuple[float, int]]) -> None:
        self.conn.executemany("UPDATE movement_segments SET distance_m = ? WHERE id = ?", changed)

    def visit_spans(self) -> list:
        return self.conn.execute("SELECT start_time, end_time, lat, lon, country, region, city FROM movement_visits").fetchall()

    def replace_days(self, rows: list[tuple]) -> None:
        self.conn.execute("DELETE FROM movement_days")
        self.conn.executemany(
            "INSERT INTO movement_days (date, lat, lon, country, region, city, seconds) VALUES (?, ?, ?, ?, ?, ?, ?)", rows)
