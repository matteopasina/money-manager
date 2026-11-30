/** Filters, grouping keys and the raw loaders every movement view builds on
 * (port of backend/services/movements/core.py). Raw rows never leave this
 * package ungrouped. */
import type { Container } from "../../context";
import { InvalidInput } from "../../errors";
import { type CountryNames, pointInRing } from "../../geo";
import { fixed, fromDays, fsum, isoDays, pyFloat, pyRe, pyRound, PyValueError } from "../../py";
import { CAR, type Expense, type MovementRepository, type Segment, type Visit } from "../../repositories/movements";

export const LEVELS = ["country", "region", "city", "place"];
export const LONG_TRIP_MODES = new Set(["FLYING", CAR]);
export const LONG_TRIP_KM = 150.0;
export const LOCAL_TRIP_KM = 20.0;
export const TX_LIST_MAX = 300;

// Not "spending at a place": transfers, payment orders and direct debits, unless filed under Travel.
const NOT_PLACE_SPENDING = pyRe("bonifico|ordenes? (de )?pago|transferencia|transfer\\b|adeudo|addebito|sepa\\b|giroconto|domiciliaci", "i");
const NOT_PLACE_CATEGORIES = new Set(["Housing", "Bills"]);
export const TRAVEL_CATEGORY = "Travel";

export const isPlaceSpending = (description: string | null, category: string): boolean =>
  category === TRAVEL_CATEGORY || (!NOT_PLACE_CATEGORIES.has(category) && !NOT_PLACE_SPENDING.test(description || ""));

const GRID: Record<string, number> = { country: 5.0, region: 1.0, city: 0.1, place: 0.001 };

export class Filters {
  dateFrom: string | null;
  dateTo: string | null;
  modes: string[];
  category: string | null;
  bbox: [number, number, number, number] | null;
  polygon: number[][] | null;

  constructor(o: { dateFrom?: string | null; dateTo?: string | null; modes?: string[]; category?: string | null;
    bbox?: [number, number, number, number] | null; polygon?: number[][] | null } = {}) {
    this.dateFrom = o.dateFrom ?? null;
    this.dateTo = o.dateTo ?? null;
    this.modes = o.modes ?? [];
    this.category = o.category ?? null;
    this.bbox = o.bbox ?? null;
    this.polygon = o.polygon ?? null;
  }

  inArea(lat: number, lon: number): boolean {
    if (this.bbox) {
      const [w, s, e, n] = this.bbox;
      if (!(s <= lat && lat <= n)) return false;
      if (w <= e && !(w <= lon && lon <= e)) return false;
      if (w > e && !(lon >= w || lon <= e)) return false;   // crosses the antimeridian
    }
    if (this.polygon && this.polygon.length && !pointInRing(lon, lat, this.polygon)) return false;
    return true;
  }
}

export function levelForZoom(zoom: number): string {
  if (zoom < 3.5) return "country";
  if (zoom < 6) return "region";
  if (zoom < 9.5) return "city";
  return "place";
}

const pyMod = (a: number, b: number) => a - b * Math.floor(a / b);

export function parseBbox(value: string | null): [number, number, number, number] | null {
  if (!value) return null;
  let parts: number[];
  try {
    parts = value.split(",").map(pyFloat);
    if (parts.length !== 4) throw new PyValueError("unpack");
  } catch {
    throw new InvalidInput("bbox non valido: attesi 4 numeri separati da virgola");
  }
  const [w, s, e, n] = parts;
  if (!(-90 <= s && s <= n && n <= 90) || !(-540 <= w && w <= 540 && -540 <= e && e <= 540)) throw new InvalidInput("bbox fuori intervallo");
  const wrap = (x: number) => pyMod(x + 180, 360) - 180;
  if (e - w >= 360) return null;
  return [wrap(w), s, wrap(e), n];
}

const gridKey = (level: string, lat: number, lon: number): [string, string] => {
  const size = GRID[level];
  return [`cell:${level}:${Math.floor(lat / size)}:${Math.floor(lon / size)}`, "Zona senza nome"];
};

/** [key, display name] of the group a point belongs to at `level`. */
export function groupKey(geo: CountryNames, level: string, country: string, region: string, city: string, lat: number, lon: number): [string, string] {
  if (level === "place") return [`place:${fixed(pyRound(lat, 3), 3)},${fixed(pyRound(lon, 3), 3)}`, ""];
  if (!country) return gridKey(level, lat, lon);
  const cname = geo.countryNames().get(country) ?? country;
  if (level === "country") return [`country:${country}`, cname];
  if (level === "region") return region ? [`region:${country}|${region}`, region] : gridKey(level, lat, lon);
  return city ? [`city:${country}|${region}|${city}`, city] : gridKey(level, lat, lon);
}

export const keyMatches = (geo: CountryNames, level: string, key: string, country: string, region: string, city: string, lat: number, lon: number) =>
  groupKey(geo, level, country, region, city, lat, lon)[0] === key;

export function levelOfKey(key: string): string {
  const kind = key.split(":")[0];
  if (kind === "cell") return key.split(":")[1];
  if (!LEVELS.includes(kind)) throw new InvalidInput("Chiave di gruppo non valida");
  return kind;
}

/** With a category filter, the globe only shows days with that spending. */
const categoryDays = (f: Filters, repo: MovementRepository) => (f.category ? repo.spendingDays(f.category, f.dateFrom, f.dateTo) : Promise.resolve(null));

export async function visitsOf(f: Filters, repo: MovementRepository): Promise<Visit[]> {
  const rows = await repo.visits(f.dateFrom, f.dateTo);
  const days = await categoryDays(f, repo);
  return rows.filter((r) => f.inArea(r.lat, r.lon) && (days === null || days.has(r.start_date)));
}

export async function segmentsOf(f: Filters, repo: MovementRepository, areaOn: "start" | "either" | "none" = "start"): Promise<Segment[]> {
  const rows = await repo.segments(f.dateFrom, f.dateTo, f.modes);
  const days = await categoryDays(f, repo);
  return rows.filter((r) => {
    if (days !== null && !days.has(r.start_date)) return false;
    if (areaOn === "start" && !f.inArea(r.start_lat, r.start_lon)) return false;
    if (areaOn === "either" && !(f.inArea(r.start_lat, r.start_lon) || f.inArea(r.end_lat, r.end_lon))) return false;
    return true;
  });
}

/** Spending in range, dated on the purchase day and joined to that day's main
 * place. Transfers, direct debits, rent and bills are left out. */
export async function expensesOf(f: Filters, repo: MovementRepository, ignoreCategory = false): Promise<Expense[]> {
  const rows = await repo.expenses(f.dateFrom, f.dateTo);
  const excluded = await repo.notSpendingCategories();
  return rows.filter((r) => !excluded.has(r.category) && isPlaceSpending(r.description, r.category)
    && (ignoreCategory || !f.category || r.category === f.category));
}

const sortedByValueDesc = (m: Map<string, number>) => [...m.entries()].sort((a, b) => b[1] - a[1]);
const roundedMap = (m: Map<string, number>, n: number) => Object.fromEntries(sortedByValueDesc(m).map(([k, v]) => [k, pyRound(v, n)]));
const add = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) ?? 0) + v);

export class Acc {
  visits = 0;
  seconds = 0;
  wlat = 0;
  wlon = 0;
  w = 0;
  first: string | null = null;
  last: string | null = null;
  km = new Map<string, number>();
  spend = 0;
  spendByCat = new Map<string, number>();
  days = new Set<string>();

  constructor(readonly key: string, readonly name: string, readonly country: string) {}

  point(lat: number, lon: number, weight: number): void {
    weight = Math.max(weight, 1.0);
    this.wlat += lat * weight;
    this.wlon += lon * weight;
    this.w += weight;
  }

  date(d: string): void {
    this.first = this.first === null || d < this.first ? d : this.first;
    this.last = this.last === null || d > this.last ? d : this.last;
  }

  payload() {
    return {
      key: this.key, name: this.name, country: this.country,
      lat: this.w ? pyRound(this.wlat / this.w, 5) : null,
      lon: this.w ? pyRound(this.wlon / this.w, 5) : null,
      visits: this.visits, seconds: Math.trunc(this.seconds),
      km_by_mode: roundedMap(this.km, 1),
      km: pyRound(fsum(this.km.values()), 1),
      spend: pyRound(this.spend, 2),
      spend_by_category: roundedMap(this.spendByCat, 2),
      first: this.first, last: this.last,
    };
  }
}

export async function groupsOf(geo: CountryNames, level: string, f: Filters, repo: MovementRepository, withSpend: boolean): Promise<Map<string, Acc>> {
  const groups = new Map<string, Acc>();
  const acc = (country: string, region: string, city: string, lat: number, lon: number): Acc => {
    const [key, name] = groupKey(geo, level, country, region, city, lat, lon);
    let g = groups.get(key);
    if (!g) groups.set(key, (g = new Acc(key, name, country)));
    return g;
  };
  for (const v of await visitsOf(f, repo)) {
    const g = acc(v.country, v.region, v.city, v.lat, v.lon);
    g.visits += 1;
    g.seconds += v.duration_s;
    g.point(v.lat, v.lon, v.duration_s);
    g.date(v.start_date);
  }
  for (const s of await segmentsOf(f, repo)) {
    const [key] = groupKey(geo, level, s.start_country, s.start_region, s.start_city, s.start_lat, s.start_lon);
    let g = groups.get(key);
    if (!g) {   // segment starting where no visit is recorded
      g = acc(s.start_country, s.start_region, s.start_city, s.start_lat, s.start_lon);
      g.point(s.start_lat, s.start_lon, 1);
    }
    add(g.km, s.type, s.distance_m / 1000);
    g.date(s.start_date);
  }
  if (withSpend) {
    for (const t of await expensesOf(f, repo)) {
      if (t.lat === null || !f.inArea(t.lat, t.lon!)) continue;
      const g = acc(t.country!, t.region!, t.city!, t.lat, t.lon!);
      if (!g.w) g.point(t.lat, t.lon!, 1);
      g.spend += -t.amount;
      add(g.spendByCat, t.category, -t.amount);
      g.days.add(t.date);
    }
  }
  return groups;
}

export function totalsOf(groups: Iterable<Acc>) {
  const km = new Map<string, number>();
  const byCat = new Map<string, number>();
  let visits = 0;
  let seconds = 0;
  let spend = 0;
  for (const g of groups) {
    visits += g.visits;
    seconds += g.seconds;
    spend += g.spend;
    for (const [m, v] of g.km) add(km, m, v);
    for (const [c, v] of g.spendByCat) add(byCat, c, v);
  }
  return {
    visits, seconds: Math.trunc(seconds), km: pyRound(fsum(km.values()), 1), km_by_mode: roundedMap(km, 1),
    spend: pyRound(spend, 2), spend_by_category: roundedMap(byCat, 2),
  } as Record<string, unknown>;
}

export function transactionsByDay(rows: Expense[]) {
  const sorted = [...rows].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.id - a.id)).slice(0, TX_LIST_MAX);
  const days = new Map<string, { date: string; total: number; place: string | null; lat: number | null; lon: number | null; transactions: unknown[] }>();
  for (const t of sorted) {
    let d = days.get(t.date);
    if (!d) days.set(t.date, (d = { date: t.date, total: 0, place: t.city || null, lat: t.lat, lon: t.lon, transactions: [] }));
    d.total = pyRound(d.total - t.amount, 2);
    d.transactions.push({ id: t.id, description: t.description, amount: pyRound(t.amount, 2), category: t.category, account: t.account });
  }
  return [...days.values()];
}

export const daysBetween = (a: string, b: string): number => isoDays(b) - isoDays(a);
export const shift = (day: string, n: number): string => fromDays(isoDays(day) + n);

export function validRange(start: unknown, end: unknown): [string, string] {
  let a: number;
  let b: number;
  try {
    a = isoDays(start);
    b = isoDays(end);
  } catch {
    throw new InvalidInput("Date non valide (formato AAAA-MM-GG)");
  }
  if (b < a) throw new InvalidInput("La data di fine precede quella di inizio");
  return [fromDays(a), fromDays(b)];
}

export type { Container };
