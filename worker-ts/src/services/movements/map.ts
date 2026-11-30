/** The globe: bubbles, arcs, places and heat for a viewport; group and arc
 * details, lasso selections, straight-line routes, import status (port of map.py). */
import type { Container } from "../../context";
import { InvalidInput } from "../../errors";
import { type CountryNames, GeoLite } from "../../geo";
import { fixed, fsum, maxBy, pyFloat, pyRound } from "../../py";
import type { MovementRepository } from "../../repositories/movements";
import {
  type Acc, daysBetween, expensesOf, Filters, groupKey, groupsOf, keyMatches, LEVELS, levelOfKey, LOCAL_TRIP_KM, LONG_TRIP_KM,
  LONG_TRIP_MODES, segmentsOf, totalsOf, transactionsByDay, visitsOf,
} from "./core";

const ROUTES_MAX_DAYS = 31;
const ROUTES_MAX_LINES = 3000;
const PLACES_MAX = 600;
const HEAT_MAX = 4000;

export const geoOf = async (c: Container) => new GeoLite(c.resources);
const desc = <T>(items: T[], key: (t: T) => number) => [...items].sort((a, b) => key(b) - key(a));
const inc = (m: Map<string, number>, k: string, by = 1) => m.set(k, (m.get(k) ?? 0) + by);

/** Curved-arc candidates between city pairs. At world level only long trips
 * (flights and car > 150 km); closer in, any inter-city trip. */
async function arcs(geo: CountryNames, level: string, f: Filters, repo: MovementRepository) {
  const minKm = level === "country" ? LONG_TRIP_KM : LOCAL_TRIP_KM;
  const pairs = new Map<string, any>();
  for (const s of await segmentsOf(f, repo, "either")) {
    const km = s.distance_m / 1000;
    if (km < minKm || (level === "country" && !LONG_TRIP_MODES.has(s.type))) continue;
    const [aKey, aName] = groupKey(geo, "city", s.start_country, s.start_region, s.start_city, s.start_lat, s.start_lon);
    const [bKey, bName] = groupKey(geo, "city", s.end_country, s.end_region, s.end_city, s.end_lat, s.end_lon);
    if (aKey === bKey) continue;
    const ends: [string, string, number, number][] = [[aKey, aName, s.start_lat, s.start_lon], [bKey, bName, s.end_lat, s.end_lon]];
    ends.sort((x, y) => (x[0] < y[0] ? -1 : 1));
    const [[k1, n1, la1, lo1], [k2, n2, la2, lo2]] = ends;
    const pid = `${k1}~${k2}`;
    let p = pairs.get(pid);
    if (!p) {
      p = { key: pid, from_name: n1, to_name: n2, trips: 0, km: 0, modes: new Map<string, number>(), first: s.start_date, last: s.start_date,
        _a: [0, 0, 0], _b: [0, 0, 0] };
      pairs.set(pid, p);
    }
    p.trips += 1;
    p.km += km;
    inc(p.modes, s.type);
    p.first = s.start_date < p.first ? s.start_date : p.first;
    p.last = s.start_date > p.last ? s.start_date : p.last;
    for (const [slot, la, lo] of [[p._a, la1, lo1], [p._b, la2, lo2]] as [number[], number, number][]) {
      slot[0] += la;
      slot[1] += lo;
      slot[2] += 1;
    }
  }
  const out = [...pairs.values()].map((p) => {
    const { _a: a, _b: b, ...rest } = p;
    return { ...rest, from: [pyRound(a[1] / a[2], 4), pyRound(a[0] / a[2], 4)], to: [pyRound(b[1] / b[2], 4), pyRound(b[0] / b[2], 4)],
      km: pyRound(p.km, 1), modes: Object.fromEntries(p.modes) };
  });
  return desc(out, (p) => p.trips).slice(0, 400);
}

/** [place clusters ≈100 m with labels, heat-map cells]. */
async function places(f: Filters, repo: MovementRepository) {
  const labels = new Map((await repo.placeLabels()).map((r) => [`${r.lat},${r.lon}`, [r.id, r.label] as [number, string]]));
  const clusters = new Map<string, any>();
  for (const v of await visitsOf(f, repo)) {
    const lat = pyRound(v.lat, 3);
    const lon = pyRound(v.lon, 3);
    const k = `${lat},${lon}`;
    let c = clusters.get(k);
    if (!c) {
      c = { lat, lon, visits: 0, seconds: 0, types: new Map<string | null, number>(), first: v.start_date, last: v.start_date, city: v.city, country: v.country };
      clusters.set(k, c);
    }
    c.visits += 1;
    c.seconds += v.duration_s;
    c.types.set(v.semantic_type, (c.types.get(v.semantic_type) ?? 0) + 1);
    c.first = v.start_date < c.first ? v.start_date : c.first;
    c.last = v.start_date > c.last ? v.start_date : c.last;
  }
  const ranked = desc([...clusters.entries()], ([, c]) => c.seconds);
  const placeRows = ranked.slice(0, PLACES_MAX).map(([k, c]) => {
    const label = labels.get(k);
    return {
      key: `place:${fixed(c.lat, 3)},${fixed(c.lon, 3)}`, lat: c.lat, lon: c.lon, visits: c.visits, seconds: c.seconds,
      semantic_type: maxBy([...c.types.entries()] as [string | null, number][], (kv) => kv[1])![0],
      label: label ? label[1] : null, label_id: label ? label[0] : null,
      city: c.city, country: c.country, first: c.first, last: c.last,
    };
  });
  const heat = ranked.slice(0, HEAT_MAX).map(([, c]) => ({ lat: c.lat, lon: c.lon, w: c.seconds }));
  return [placeRows, heat] as const;
}

/** Everything the globe needs for one viewport, already aggregated. */
export async function mapView(c: Container, level: string, f: Filters, layers: Iterable<string> = ["places", "spending"]) {
  const layerSet = new Set(layers);
  if (!LEVELS.includes(level)) throw new InvalidInput("Livello non valido");
  const geo = await geoOf(c);
  const repo = c.movements;
  const out: Record<string, unknown> = { level, geo_available: await geo.available() };
  const groups = await groupsOf(geo, level === "place" ? "city" : level, f, repo, true);
  out.bubbles = desc([...groups.values()].filter((g) => g.visits || g.km.size).map((g) => g.payload()), (b) => b.seconds);
  out.arcs = await arcs(geo, level, f, repo);
  if (layerSet.has("spending")) {
    const colors = await repo.categoryColors();
    const spend = [];
    for (const g of groups.values()) {
      if (g.spend <= 0) continue;
      const p = g.payload();
      const top = Object.keys(p.spend_by_category)[0] ?? "Other";
      spend.push({ key: p.key, name: p.name, lat: p.lat, lon: p.lon, amount: p.spend, by_category: p.spend_by_category,
        top_category: top, color: colors.get(top) ?? "#8A7864", days: g.days.size });
    }
    out.spending = desc(spend, (s) => s.amount);
  }
  if (level === "place") [out.places, out.heat] = await places(f, repo);
  out.totals = totalsOf(groups.values());
  return out;
}

export async function groupDetail(c: Container, key: string, f: Filters) {
  const level = levelOfKey(key);
  const geo = await geoOf(c);
  const repo = c.movements;
  const groups = await groupsOf(geo, level, f, repo, true);
  const g: Acc | undefined = groups.get(key);
  if (!g) return { key, found: false };
  const payload: Record<string, unknown> = g.payload();
  const visits = (await visitsOf(f, repo)).filter((v) => keyMatches(geo, level, key, v.country, v.region, v.city, v.lat, v.lon));
  const types = new Map<string, number>();
  const sub = new Map<string, [number, number]>();
  const subLevel = ({ country: "region", region: "city", city: "place", place: "place" } as Record<string, string>)[level];
  const labels = new Map((await repo.placeLabels()).map((r) => [`place:${fixed(r.lat, 3)},${fixed(r.lon, 3)}`, r.label]));
  for (const v of visits) {
    inc(types, String(v.semantic_type));
    const [sk, sn0] = groupKey(geo, subLevel, v.country, v.region, v.city, v.lat, v.lon);
    const sn = sn0 || labels.get(sk) || "";
    const slot = sub.get(sn || sk) ?? [0, 0];
    slot[0] += 1;
    slot[1] += v.duration_s;
    sub.set(sn || sk, slot);
  }
  const txs = (await expensesOf(f, repo)).filter((t) => t.lat !== null && keyMatches(geo, level, key, t.country!, t.region!, t.city!, t.lat, t.lon!));
  let label = null;
  if (level === "place") {
    const [lat, lon] = key.split(":").slice(1).join(":").split(",").map(pyFloat);
    const row = await repo.placeLabelAt(lat, lon);
    label = row ? { id: row.id, label: row.label } : null;
  }
  Object.assign(payload, {
    found: true, level, label,
    semantic_types: Object.fromEntries(desc([...types.entries()], (kv) => kv[1])),
    children: level !== "place" ? desc([...sub.entries()], (kv) => kv[1][1]).slice(0, 12).map(([n, v]) => ({ name: n, visits: v[0], seconds: v[1] })) : [],
    transactions_by_day: transactionsByDay(txs),
    days_with_spend: new Set(txs.map((t) => t.date)).size,
  });
  return payload;
}

export async function arcDetail(c: Container, key: string, f: Filters) {
  const i = key.indexOf("~");
  if (i < 0) throw new InvalidInput("Chiave del viaggio non valida");
  const k1 = key.slice(0, i);
  const k2 = key.slice(i + 1);
  const geo = await geoOf(c);
  const trips = [];
  for (const s of await segmentsOf(f, c.movements, "none")) {
    const a = groupKey(geo, "city", s.start_country, s.start_region, s.start_city, s.start_lat, s.start_lon)[0];
    const b = groupKey(geo, "city", s.end_country, s.end_region, s.end_city, s.end_lat, s.end_lon)[0];
    const pair = new Set([a, b]);
    const want = new Set([k1, k2]);
    if (pair.size !== want.size || ![...pair].every((x) => want.has(x))) continue;
    trips.push({ date: s.start_date, start_time: s.start_time, mode: s.type, km: pyRound(s.distance_m / 1000, 1), duration_s: s.duration_s,
      from: s.start_city || null, to: s.end_city || null });
  }
  trips.sort((x, y) => (x.start_time < y.start_time ? 1 : x.start_time > y.start_time ? -1 : 0));
  const modes = new Map<string, number>();
  for (const t of trips) inc(modes, t.mode);
  return { key, trips: trips.slice(0, 200), count: trips.length, km: pyRound(fsum(trips.map((t) => t.km)), 1), modes: Object.fromEntries(modes) };
}

/** Totals inside a lasso/box. */
export async function selection(c: Container, f: Filters) {
  if (!(f.polygon && f.polygon.length) && !f.bbox) throw new InvalidInput("Serve un'area da selezionare");
  const geo = await geoOf(c);
  const repo = c.movements;
  const groups = await groupsOf(geo, "city", f, repo, true);
  const totals = totalsOf(groups.values());
  const txs = (await expensesOf(f, repo)).filter((t) => t.lat !== null && f.inArea(t.lat, t.lon!));
  const top = desc([...groups.values()].map((g) => g.payload()), (p) => p.seconds).slice(0, 10);
  totals.places = top.map((p) => ({ key: p.key, name: p.name, seconds: p.seconds, visits: p.visits }));
  totals.transactions_by_day = transactionsByDay(txs);
  return totals;
}

/** Straight start→end lines per segment, only for short ranges. */
export async function routes(c: Container, f: Filters) {
  if (!f.dateFrom || !f.dateTo || daysBetween(f.dateFrom, f.dateTo) > ROUTES_MAX_DAYS) return { lines: [], limited: true, max_days: ROUTES_MAX_DAYS };
  const segs = desc(await segmentsOf(f, c.movements, "either"), (s) => s.distance_m);
  return {
    limited: false, max_days: ROUTES_MAX_DAYS, lines: segs.slice(0, ROUTES_MAX_LINES).map((s) => ({
      mode: s.type, date: s.start_date, km: pyRound(s.distance_m / 1000, 1),
      coords: [[pyRound(s.start_lon, 5), pyRound(s.start_lat, 5)], [pyRound(s.end_lon, 5), pyRound(s.end_lat, 5)]],
    })),
  };
}

export async function status(c: Container) {
  const { segments: seg, visits: vis, modes, transactions: tx } = await c.movements.status();
  const starts = [seg[1], vis[1]].filter(Boolean) as string[];
  const ends = [seg[2], vis[2]].filter(Boolean) as string[];
  return {
    segments: seg[0], visits: vis[0], first: starts.length ? starts.sort()[0] : null, last: ends.length ? ends.sort().at(-1) : null,
    modes, geo_available: await (await geoOf(c)).available(), transactions_first: tx[0], transactions_last: tx[1],
  };
}

export async function setPlaceLabel(c: Container, lat: number, lon: number, label: string | null) {
  label = (label || "").trim();
  if (!label) throw new InvalidInput("L'etichetta non può essere vuota");
  if ([...label].length > 60) throw new InvalidInput("Etichetta troppo lunga (max 60 caratteri)");
  if (!(-90 <= lat && lat <= 90 && -180 <= lon && lon <= 180)) throw new InvalidInput("Coordinate non valide");
  return { id: await c.movements.setPlaceLabel(pyRound(lat, 3), pyRound(lon, 3), label), label };
}

export async function listPlaceLabels(c: Container) {
  return (await c.movements.placeLabels(true)).map((r) => ({ id: r.id, label: r.label, key: `place:${fixed(r.lat, 3)},${fixed(r.lon, 3)}` }));
}
