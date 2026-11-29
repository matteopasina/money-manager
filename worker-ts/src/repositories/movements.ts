/** Location history (movement_*), place labels, homes, trip flags, fuel prices
 * (port of backend/db/repositories/movements.py). Rows carry raw coordinates:
 * they never leave the movement services unaggregated. */
import type { Db, Param } from "../db";

/** The day a purchase happened: the earlier of date/value_date, if within 10 days. */
export const PURCHASE_DAY_SQL = "(CASE WHEN t.value_date IS NOT NULL AND t.value_date <> '' AND t.value_date < t.date "
  + "AND julianday(t.date) - julianday(t.value_date) <= 10 THEN t.value_date ELSE t.date END)";
export const CAR = "IN_PASSENGER_VEHICLE";
const HOME_COLUMNS = "id, label, lat, lon, radius_km, start_date, end_date";

export interface Visit {
  start_date: string;
  start_time: string;
  end_time: string;
  duration_s: number;
  lat: number;
  lon: number;
  semantic_type: string | null;
  country: string;
  region: string;
  city: string;
}

export interface Segment {
  id: number;
  start_time: string;
  end_time: string;
  start_date: string;
  duration_s: number;
  type: string;
  distance_m: number;
  start_lat: number;
  start_lon: number;
  end_lat: number;
  end_lon: number;
  start_country: string;
  start_region: string;
  start_city: string;
  end_country: string;
  end_region: string;
  end_city: string;
}

export interface Day {
  date: string;
  lat: number;
  lon: number;
  country: string;
}

export interface Expense {
  id: number;
  date: string;
  booked_date: string;
  description: string;
  amount: number;
  category: string;
  account: string;
  lat: number | null;
  lon: number | null;
  country: string | null;
  region: string | null;
  city: string | null;
}

export interface Home {
  id: number;
  label: string;
  lat: number;
  lon: number;
  radius_km: number;
  start_date: string | null;
  end_date: string | null;
}

function dateRange(column: string, from?: string | null, to?: string | null): [string, Param[]] {
  const clauses: string[] = [];
  const params: Param[] = [];
  if (from) {
    clauses.push(`${column} >= ?`);
    params.push(from);
  }
  if (to) {
    clauses.push(`${column} <= ?`);
    params.push(to);
  }
  return [clauses.join(" AND ") || "1=1", params];
}

const VISIT_COLUMNS = "start_date, start_time, end_time, duration_s, lat, lon, semantic_type, country, region, city";

export class MovementRepository {
  constructor(readonly db: Db) {}

  visits(from?: string | null, to?: string | null): Promise<Visit[]> {
    const [where, params] = dateRange("start_date", from, to);
    return this.db.all<Visit>(`SELECT ${VISIT_COLUMNS} FROM movement_visits WHERE ${where}`, ...params);
  }

  segments(from?: string | null, to?: string | null, modes: string[] = []): Promise<Segment[]> {
    let [where, params] = dateRange("start_date", from, to);
    if (modes.length) {
      where += ` AND type IN (${modes.map(() => "?").join(",")})`;
      params = [...params, ...modes];
    }
    return this.db.all<Segment>(`SELECT * FROM movement_segments WHERE ${where}`, ...params);
  }

  /** Rows whose start_date falls in any of `spans`, in (start_date, rowid) order;
   * chunked to stay under D1's 100 bound parameters per statement. */
  private async inSpans<T>(select: string, table: string, spans: [string, string][]): Promise<T[]> {
    const out: T[] = [];
    for (let i = 0; i < spans.length; i += 45) {
      const chunk = spans.slice(i, i + 45);
      const where = chunk.map(() => "(start_date >= ? AND start_date <= ?)").join(" OR ");
      out.push(...await this.db.all<T>(`SELECT ${select} FROM ${table} WHERE ${where} ORDER BY start_date, rowid`, ...chunk.flat()));
    }
    return out;
  }

  visitsIn(spans: [string, string][]): Promise<Visit[]> {
    return this.inSpans<Visit>(VISIT_COLUMNS, "movement_visits", spans);
  }

  segmentsIn(spans: [string, string][]): Promise<Segment[]> {
    return this.inSpans<Segment>("*", "movement_segments", spans);
  }

  days(from?: string | null, to?: string | null): Promise<Day[]> {
    const [where, params] = dateRange("date", from, to);
    return this.db.all<Day>(`SELECT date, lat, lon, country FROM movement_days WHERE ${where} ORDER BY date`, ...params);
  }

  /** Spending dated on the purchase day, joined to that day's main place. */
  expenses(from?: string | null, to?: string | null): Promise<Expense[]> {
    const [where, params] = dateRange(PURCHASE_DAY_SQL, from, to);
    return this.db.all<Expense>(
      `SELECT t.id, ${PURCHASE_DAY_SQL} AS date, t.date AS booked_date, t.description,
              COALESCE(t.amount_base, t.amount) AS amount,
              COALESCE(NULLIF(t.category, ''), 'Uncategorized') AS category, a.name AS account,
              d.lat, d.lon, d.country, d.region, d.city
       FROM transactions t
       JOIN accounts a ON a.id = t.account_id
       LEFT JOIN movement_days d ON d.date = ${PURCHASE_DAY_SQL}
       WHERE ${where} AND COALESCE(t.amount_base, t.amount) < 0`, ...params);
  }

  async spendingDays(category: string, from?: string | null, to?: string | null): Promise<Set<string>> {
    const [where, params] = dateRange(PURCHASE_DAY_SQL, from, to);
    const rows = await this.db.raw<[string]>(
      `SELECT DISTINCT ${PURCHASE_DAY_SQL} FROM transactions t WHERE ${where} `
      + "AND COALESCE(NULLIF(t.category, ''), 'Uncategorized') = ? AND COALESCE(t.amount_base, t.amount) < 0", ...params, category);
    return new Set(rows.map((r) => r[0]));
  }

  async notSpendingCategories(): Promise<Set<string>> {
    return new Set((await this.db.raw<[string]>("SELECT name FROM categories WHERE is_transfer = 1 OR is_income = 1")).map((r) => r[0]));
  }

  async categoryColors(): Promise<Map<string, string>> {
    return new Map((await this.db.all<{ name: string; color: string }>("SELECT name, color FROM categories")).map((r) => [r.name, r.color]));
  }

  async status() {
    const seg = (await this.db.raw<[number, string | null, string | null]>("SELECT COUNT(*) n, MIN(start_date) a, MAX(start_date) b FROM movement_segments"))[0];
    const vis = (await this.db.raw<[number, string | null, string | null]>("SELECT COUNT(*) n, MIN(start_date) a, MAX(start_date) b FROM movement_visits"))[0];
    const modes = (await this.db.raw<[string]>("SELECT DISTINCT type FROM movement_segments ORDER BY type")).map((r) => r[0]);
    const tx = (await this.db.raw<[string | null, string | null]>("SELECT MIN(date), MAX(date) FROM transactions"))[0];
    return { segments: seg, visits: vis, modes, transactions: tx };
  }

  async homeCountry(): Promise<string> {
    return (await this.db.value<string>("SELECT country FROM movement_visits WHERE country <> '' GROUP BY country "
      + "ORDER BY SUM(duration_s) DESC LIMIT 1")) ?? "";
  }

  /** The city with most time ever spent, and its time-weighted centre. */
  mostVisitedCity() {
    return this.db.first<{ country: string; region: string; city: string; lat: number; lon: number }>(
      "SELECT country, region, city, SUM(duration_s * lat) / SUM(duration_s) lat, SUM(duration_s * lon) / SUM(duration_s) lon "
      + "FROM movement_visits WHERE city <> '' AND duration_s > 0 GROUP BY country, region, city "
      + "ORDER BY SUM(duration_s) DESC LIMIT 1");
  }

  async firstSeenCountries(): Promise<Map<string, string>> {
    return new Map(await this.db.raw<[string, string]>("SELECT country, MIN(start_date) FROM movement_visits WHERE country <> '' GROUP BY country"));
  }

  async daysAbroad(home: string): Promise<Map<string, string>> {
    return new Map(await this.db.raw<[string, string]>("SELECT date, country FROM movement_days WHERE country <> '' AND country <> ?", home));
  }

  carSegments() {
    return this.db.all<{ start_date: string; distance_m: number; start_country: string }>(
      "SELECT start_date, distance_m, start_country FROM movement_segments WHERE type = ?", CAR);
  }

  categoryPurchases(category: string) {
    return this.db.all<{ date: string; description: string; amount: number }>(
      `SELECT ${PURCHASE_DAY_SQL} date, t.description, COALESCE(t.amount_base, t.amount) amount FROM transactions t WHERE t.category = ?`, category);
  }

  /** Changes whenever anything trips are computed from changes (visits, segments,
   * days, homes, spending, categories). Computed in SQL: no rows reach the Worker. */
  async tripsFingerprint(): Promise<string> {
    const row = await this.db.raw(
      `SELECT (SELECT COUNT(*) || ':' || IFNULL(MAX(rowid), 0) || ':' || TOTAL(duration_s) || ':' || TOTAL(lat) FROM movement_visits),
              (SELECT COUNT(*) || ':' || IFNULL(MAX(rowid), 0) || ':' || TOTAL(distance_m) || ':' || TOTAL(end_lat) FROM movement_segments),
              (SELECT COUNT(*) || ':' || TOTAL(lat) || ':' || TOTAL(seconds) FROM movement_days),
              (SELECT IFNULL(GROUP_CONCAT(id || '|' || label || '|' || lat || '|' || lon || '|' || radius_km || '|' || IFNULL(start_date, '') || '|' || IFNULL(end_date, ''), ';'), '') FROM movement_homes),
              (SELECT COUNT(*) || ':' || IFNULL(MAX(id), 0) || ':' || TOTAL(amount) || ':' || TOTAL(amount_base) || ':'
                      || TOTAL(id * (LENGTH(IFNULL(category, '')) + LENGTH(description) + LENGTH(IFNULL(value_date, '')) + LENGTH(date))) FROM transactions),
              (SELECT IFNULL(GROUP_CONCAT(name || is_income || is_transfer, ';'), '') FROM categories)`);
    return JSON.stringify(row[0]);
  }

  // ── Place labels ──

  placeLabels(orderByLabel = false) {
    return this.db.all<{ id: number; lat: number; lon: number; label: string }>(
      `SELECT id, lat, lon, label FROM movement_places${orderByLabel ? " ORDER BY label" : ""}`);
  }

  placeLabelAt(lat: number, lon: number) {
    return this.db.first<{ id: number; label: string }>("SELECT id, label FROM movement_places WHERE lat = ? AND lon = ?", lat, lon);
  }

  async setPlaceLabel(lat: number, lon: number, label: string): Promise<number> {
    await this.db.run("INSERT INTO movement_places (lat, lon, label) VALUES (?, ?, ?) ON CONFLICT(lat, lon) DO UPDATE SET label = excluded.label",
      lat, lon, label);
    return (await this.db.value<number>("SELECT id FROM movement_places WHERE lat = ? AND lon = ?", lat, lon))!;
  }

  async deletePlaceLabel(id: number): Promise<boolean> {
    return (await this.db.run("DELETE FROM movement_places WHERE id = ?", id)).meta.changes > 0;
  }

  // ── Trip flags ──

  tripFlags() {
    return this.db.all<{ id: number; start_date: string; end_date: string; note: string }>(
      "SELECT id, start_date, end_date, note FROM trip_flags ORDER BY start_date DESC");
  }

  async flagRanges(): Promise<[string, string][]> {
    return this.db.raw<[string, string]>("SELECT start_date, end_date FROM trip_flags");
  }

  async createTripFlag(start: string, end: string, note: string, createdAt: string): Promise<number> {
    return (await this.db.run("INSERT INTO trip_flags (start_date, end_date, note, created_at) VALUES (?, ?, ?, ?)", start, end, note, createdAt)).meta.last_row_id;
  }

  async updateTripFlag(id: number, start: string, end: string, note: string): Promise<boolean> {
    return (await this.db.run("UPDATE trip_flags SET start_date = ?, end_date = ?, note = ? WHERE id = ?", start, end, note, id)).meta.changes > 0;
  }

  async deleteTripFlag(id: number): Promise<boolean> {
    return (await this.db.run("DELETE FROM trip_flags WHERE id = ?", id)).meta.changes > 0;
  }

  // ── Fuel prices ──

  fuelPrices() {
    return this.db.all<{ month: string; eur_per_litre: number }>("SELECT month, eur_per_litre FROM fuel_prices ORDER BY month DESC");
  }

  async setFuelPrice(month: string, eurPerLitre: number): Promise<void> {
    await this.db.run("INSERT INTO fuel_prices (month, eur_per_litre) VALUES (?, ?) ON CONFLICT(month) DO UPDATE SET eur_per_litre = excluded.eur_per_litre",
      month, eurPerLitre);
  }

  // ── Homes over time ──

  homes(): Promise<Home[]> {
    return this.db.all<Home>(`SELECT ${HOME_COLUMNS} FROM movement_homes ORDER BY start_date`);
  }

  async createHome(values: Param[]): Promise<number> {
    return (await this.db.run("INSERT INTO movement_homes (label, lat, lon, radius_km, start_date, end_date) VALUES (?, ?, ?, ?, ?, ?)", ...values)).meta.last_row_id;
  }

  async updateHome(id: number, values: Param[]): Promise<boolean> {
    return (await this.db.run("UPDATE movement_homes SET label=?, lat=?, lon=?, radius_km=?, start_date=?, end_date=? WHERE id=?", ...values, id)).meta.changes > 0;
  }

  async deleteHome(id: number): Promise<boolean> {
    return (await this.db.run("DELETE FROM movement_homes WHERE id = ?", id)).meta.changes > 0;
  }

  // ── Timeline import ──

  static SEGMENT_INSERT = `INSERT OR IGNORE INTO movement_segments
    (start_time, end_time, start_date, duration_s, type, distance_m,
     start_lat, start_lon, end_lat, end_lon,
     start_country, start_region, start_city, end_country, end_region, end_city)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

  static VISIT_INSERT = `INSERT OR IGNORE INTO movement_visits
    (start_time, end_time, start_date, duration_s, lat, lon, semantic_type, country, region, city)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

  addSegments(rows: Param[][]): Promise<number> {
    return rows.length ? this.db.executeMany(MovementRepository.SEGMENT_INSERT, rows) : Promise.resolve(0);
  }

  addVisits(rows: Param[][]): Promise<number> {
    return rows.length ? this.db.executeMany(MovementRepository.VISIT_INSERT, rows) : Promise.resolve(0);
  }

  segmentGeometry() {
    return this.db.all<{ id: number; type: string; distance_m: number; duration_s: number; start_lat: number; start_lon: number; end_lat: number; end_lon: number }>(
      "SELECT id, type, distance_m, duration_s, start_lat, start_lon, end_lat, end_lon FROM movement_segments");
  }

  async setDistances(changed: [number, number][]): Promise<void> {
    for (let i = 0; i < changed.length; i += 400) {
      await this.db.executeMany("UPDATE movement_segments SET distance_m = ? WHERE id = ?", changed.slice(i, i + 400));
    }
  }

  visitSpans() {
    return this.db.all<{ start_time: string; end_time: string; lat: number; lon: number; country: string; region: string; city: string }>(
      "SELECT start_time, end_time, lat, lon, country, region, city FROM movement_visits");
  }

  /** The old days are never visible without the new ones: one batch. */
  async replaceDays(rows: Param[][]): Promise<void> {
    await this.db.batchMany([["DELETE FROM movement_days", [[]]],
      ["INSERT INTO movement_days (date, lat, lon, country, region, city, seconds) VALUES (?, ?, ?, ?, ?, ?, ?)", rows]]);
  }
}
