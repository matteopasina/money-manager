/** Trips (runs of days away from the home active at the time), the travel
 * costs that belong to them, and the headline highlights (port of travel.py). */
import type { Container } from "../../context";
import { InvalidInput } from "../../errors";
import { type CountryNames, haversineKm } from "../../geo";
import { fsum, maxBy, pyRe, pyRound, pyTitle } from "../../py";
import type { Expense, MovementRepository, Segment, Visit } from "../../repositories/movements";
import { daysBetween, expensesOf, Filters, segmentsOf, shift, TRAVEL_CATEGORY, transactionsByDay, validRange, visitsOf } from "./core";
import { type HomeTimeline, homesOf, homeTimeline } from "./homes";
import { geoOf } from "./map";

const LEG_MATCH_KM = 150;
export const TRIP_CATEGORIES = ["Food", "Groceries", "Transport", "Entertainment"];
type Trip = Record<string, any>;

const desc = <T>(items: T[], key: (t: T) => number) => [...items].sort((a, b) => key(b) - key(a));
const byStr = <T>(key: (t: T) => string, reverse = false) => (a: T, b: T) => {
  const x = key(a);
  const y = key(b);
  return (x < y ? -1 : x > y ? 1 : 0) * (reverse ? -1 : 1);
};

/** Runs of consecutive away days that count as a trip: two days or more, or one day abroad. */
async function tripRuns(repo: MovementRepository, f: Filters, timeline: HomeTimeline): Promise<[string, string][]> {
  const runs: [string, string, boolean][] = [];
  for (const d of await repo.days(f.dateFrom, f.dateTo)) {
    if (timeline.atHome(d.date, d.lat, d.lon) || !timeline.active(d.date).length) continue;
    const abroad = Boolean(d.country) && d.country !== timeline.country(d.date);
    const last = runs.at(-1);
    if (last && daysBetween(last[1], d.date) === 1) {
      last[1] = d.date;
      last[2] = last[2] || abroad;
    } else runs.push([d.date, d.date, abroad]);
  }
  return runs.filter(([a, b, abroad]) => abroad || daysBetween(a, b) >= 1).map(([a, b]) => [a, b]);
}

const lowerBound = (keys: string[], x: string) => {
  let lo = 0, hi = keys.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (keys[mid] < x) lo = mid + 1; else hi = mid;
  }
  return lo;
};
const upperBound = (keys: string[], x: string) => {
  let lo = 0, hi = keys.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (keys[mid] <= x) lo = mid + 1; else hi = mid;
  }
  return lo;
};

/** Visits, segments and expenses for every trip, read with a few queries; a
 * trip's slice is the rows, in the order, its own range queries return. */
class Preloaded {
  visits: Visit[] = [];
  segments: Segment[] = [];
  private visitKeys: string[] = [];
  private segmentKeys: string[] = [];
  private order: number[] = [];
  private expenseKeys: string[] = [];

  constructor(readonly expenses: Expense[]) {}

  static async load(repo: MovementRepository, runs: [string, string][], expenses: Expense[]): Promise<Preloaded> {
    const p = new Preloaded(expenses);
    const spans: [string, string][] = [];
    for (const [a, b] of runs.map(([a, b]) => [shift(a, -1), shift(b, 1)] as [string, string]).sort(byStr((x) => `${x[0]}|${x[1]}`))) {
      const last = spans.at(-1);
      if (last && a <= last[1]) last[1] = last[1] > b ? last[1] : b;
      else spans.push([a, b]);
    }
    if (spans.length) {
      p.visits = await repo.visitsIn(spans);
      p.segments = await repo.segmentsIn(spans);
    }
    p.visitKeys = p.visits.map((v) => v.start_date);
    p.segmentKeys = p.segments.map((s) => s.start_date);
    p.order = expenses.map((_, i) => i).sort((i, j) => (expenses[i].date < expenses[j].date ? -1 : expenses[i].date > expenses[j].date ? 1 : i - j));
    p.expenseKeys = p.order.map((i) => expenses[i].date);
    return p;
  }

  visitsBetween(a: string, b: string) {
    return this.visits.slice(lowerBound(this.visitKeys, a), upperBound(this.visitKeys, b));
  }

  segmentsBetween(a: string, b: string) {
    return this.segments.slice(lowerBound(this.segmentKeys, a), upperBound(this.segmentKeys, b));
  }

  /** In the full history's order (transactions rowid), like a range query. */
  expensesBetween(a: string, b: string) {
    return this.order.slice(lowerBound(this.expenseKeys, a), upperBound(this.expenseKeys, b)).sort((x, y) => x - y).map((i) => this.expenses[i]);
  }
}

async function tripSummary(geo: CountryNames, repo: MovementRepository, start: string, end: string, timeline: HomeTimeline,
                           detail = false, pre: Preloaded | null = null): Promise<Trip | null> {
  const names = geo.countryNames();
  let rawVisits: Visit[];
  let rawSegs: Segment[];
  let rawTxs: Expense[];
  if (pre === null) {
    rawVisits = await visitsOf(new Filters({ dateFrom: start, dateTo: end }), repo);
    rawSegs = await segmentsOf(new Filters({ dateFrom: shift(start, -1), dateTo: shift(end, 1) }), repo, "none");
    rawTxs = await expensesOf(new Filters({ dateFrom: start, dateTo: end }), repo);
  } else {
    rawVisits = pre.visitsBetween(start, end);
    rawSegs = pre.segmentsBetween(shift(start, -1), shift(end, 1));
    rawTxs = pre.expensesBetween(start, end);
  }
  const visits = rawVisits.filter((v) => !timeline.atHome(v.start_date, v.lat, v.lon));
  const nearTrip = (lat: number, lon: number) => visits.some((v) => haversineKm(lat, lon, v.lat, v.lon) <= LEG_MATCH_KM);
  const inTrip = (s: Segment) => {
    if (start <= s.start_date && s.start_date <= end) return true;
    // Outbound legs must end, and return legs start, where the trip took place.
    if (s.start_date < start) return !timeline.atHome(start, s.end_lat, s.end_lon) && nearTrip(s.end_lat, s.end_lon);
    return !timeline.atHome(end, s.start_lat, s.start_lon) && nearTrip(s.start_lat, s.start_lon);
  };
  const segs = rawSegs.filter(inTrip);
  const countrySecs = new Map<string, number>();
  const citySecs = new Map<string, { c: string; n: string; v: number[] }>();
  for (const v of visits) {
    if (v.country) countrySecs.set(v.country, (countrySecs.get(v.country) ?? 0) + v.duration_s);
    const k = JSON.stringify([v.country, v.city || ""]);
    let slot = citySecs.get(k);
    if (!slot) citySecs.set(k, (slot = { c: v.country, n: v.city || "", v: [0, 0, 0, 0, 0] }));
    slot.v[0] += v.duration_s;
    slot.v[1] += 1;
    const w = Math.max(v.duration_s, 1);
    slot.v[2] += v.lat * w;
    slot.v[3] += v.lon * w;
    slot.v[4] += w;
  }
  if (!visits.length && !segs.length) return null;
  const homeCc = timeline.country(start);
  const countries = desc([...countrySecs.entries()], (kv) => kv[1]).map(([c]) => c);
  const citiesRanked = desc([...citySecs.values()], (x) => x.v[0]);
  const cities = citiesRanked.filter((x) => x.n);
  const abroad = countries.filter((c) => c !== homeCc);
  const days = daysBetween(start, end) + 1;
  if (days < 2 && !abroad.length) return null;
  let name: string;
  if (abroad.length) {
    // A second country only when it was a real part of the trip, not a layover.
    const main = [abroad[0], ...abroad.slice(1, 2).filter((c) => countrySecs.get(c)! >= 0.3 * countrySecs.get(abroad[0])!)];
    name = main.map((c) => names.get(c) ?? c).join(", ");
  } else name = cities.length ? cities[0].n : "Viaggio";
  const km = new Map<string, number>();
  for (const s of segs) km.set(s.type, (km.get(s.type) ?? 0) + s.distance_m / 1000);
  const txs = rawTxs.filter((t) => TRIP_CATEGORIES.includes(t.category));
  const byCat = new Map<string, number>();
  for (const t of txs) byCat.set(t.category, (byCat.get(t.category) ?? 0) + -t.amount);
  const out: Trip = {
    id: start, start_date: start, end_date: end, days, name, abroad: abroad.length > 0,
    countries: countries.map((c) => names.get(c) ?? c), country_codes: countries,
    cities: cities.slice(0, 5).map((x) => x.n),
    km: pyRound(fsum(km.values())),
    km_by_mode: Object.fromEntries(desc([...km.entries()], (kv) => kv[1]).filter(([, v]) => v >= 1).map(([m, v]) => [m, pyRound(v)])),
    spend: pyRound(fsum(byCat.values()), 2), spend_on_spot: pyRound(fsum(byCat.values()), 2), spend_travel: 0.0, travel_costs: [],
    spend_by_category: Object.fromEntries(desc([...byCat.entries()], (kv) => kv[1]).map(([c, v]) => [c, pyRound(v, 2)])),
  };
  if (detail) {
    segs.sort(byStr((s) => s.start_time));
    out.movements = segs.filter((s) => s.distance_m >= 300).map((s) => ({
      date: s.start_date, start_time: s.start_time, mode: s.type, km: pyRound(s.distance_m / 1000, 1), duration_s: s.duration_s,
      from: s.start_city || null, to: s.end_city || null,
      coords: [[pyRound(s.start_lon, 4), pyRound(s.start_lat, 4)], [pyRound(s.end_lon, 4), pyRound(s.end_lat, 4)]],
    }));
    out.places = citiesRanked.slice(0, 40).map(({ c, n, v }) => ({
      key: `tripcity:${c}|${n}`, name: n || "Luogo", country: names.get(c) ?? c,
      lat: pyRound(v[2] / v[4], 4), lon: pyRound(v[3] / v[4], 4), seconds: Math.trunc(v[0]), visits: v[1],
    }));
    out.transactions_by_day = transactionsByDay(txs);
    const pts: number[][] = [...out.movements.flatMap((m: any) => m.coords), ...out.places.map((p: any) => [p.lon, p.lat])];
    if (pts.length) {
      out.bbox = [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
    }
  }
  return out;
}

const FLIGHT = pyRe("ryanair|easyjet|wizz|vueling|volotea|lufthansa|\\bklm\\b|air ?france|ita airways|alitalia|iberia|binter|"
  + "norwegian air|\\bsas\\b|swiss int|tap air|aegean|turkish air|emirates|qatar|eurowings|transavia|\\bjet2|airline|aerolinea", "i");
const LODGING = pyRe("hotel|hoteles|alojamiento|booking\\.com|airbnb|hostel|b&b|\\bbnb\\b|coliving|residence|camping|\\binn\\b|"
  + "resort|agriturismo|ostello|apartamento|guesthouse|motel", "i");
const RENTAL = pyRe("hertz|thrifty|\\bavis\\b|europcar|sixt|rent ?a ?car|car rental|\\brac\\b|auto ?rei|goldcar|cicar|topcar|budget rent", "i");
const PACKAGE = pyRe("weroad|tour operator", "i");
// Company seats printed on card statements: never evidence of a destination.
const SEAT_WORDS = new Set(["amsterdam", "dublin", "luton", "milano", "milan", "london", "norwalk"]);
const KIND_LABEL: Record<string, string> = { flight: "volo", lodging: "alloggio", rental: "noleggio", package: "pacchetto", other: "viaggio" };
const BEFORE_RULES: Record<string, number> = { flight: 150, lodging: 90, rental: 90, package: 180 };

function travelKind(description: string | null, category: string): string | null {
  if (category !== TRAVEL_CATEGORY) return null;
  const d = description || "";
  for (const [kind, rx] of [["flight", FLIGHT], ["package", PACKAGE], ["rental", RENTAL], ["lodging", LODGING]] as [string, RegExp][]) {
    if (rx.test(d)) return kind;
  }
  return "other";
}

function destinationWords(geo: CountryNames, trip: Trip): string[] {
  const en = geo.countryNamesEn();
  const words = new Set<string>([...trip.cities.map((w: string) => w.toLowerCase()), ...trip.countries.map((c: string) => c.toLowerCase()),
    ...trip.country_codes.map((c: string) => (en.get(c) ?? "").toLowerCase())]);
  return [...words].filter((w) => [...w].length >= 4 && !SEAT_WORDS.has(w));
}

const fits = (kind: string, trip: Trip) => (kind === "flight" ? "FLYING" in trip.km_by_mode : kind === "package" ? trip.abroad : trip.days >= 2);
const tIn = (trip: Trip, day: string) => trip.start_date <= day && day <= trip.end_date;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Each flight/hotel/rental purchase goes to at most one trip: paid during it,
 * names its destination, or bought shortly before the next trip that fits. */
function assignTravelCosts(geo: CountryNames, allTrips: Trip[], expenses: Expense[]): Map<string, any[]> {
  const byStart = [...allTrips].sort(byStr((t) => t.start_date));
  const words = new Map(byStart.map((t) => [t.id, destinationWords(geo, t)]));
  const windows = new Map([0, 1].map((pad) => [pad, byStart.map((t) => [shift(t.start_date, -pad), shift(t.end_date, pad), t] as [string, string, Trip])]));
  const patterns = new Map<string, RegExp>();
  const out = new Map<string, any[]>();
  for (const tx of expenses) {
    const kind = travelKind(tx.description, tx.category);
    if (!kind) continue;
    const day = tx.date;
    const text = (tx.description || "").toLowerCase();
    let target: Trip | null = null;
    let reason = "";
    // Departure and return days count (packages are paid for the next trip, never the one ending).
    const pad = kind === "package" ? 0 : 1;
    const during = windows.get(pad)!.find(([a, b]) => a <= day && day <= b)?.[2];
    if (during) {
      target = during;
      reason = tIn(during, day) ? "pagato durante il viaggio" : day < during.start_date ? "pagato il giorno della partenza" : "pagato il giorno del rientro";
    }
    if (!target) {
      const horizon = shift(day, 180);
      for (const t of byStart) {
        if (day < t.start_date && t.start_date <= horizon) {
          const hit = words.get(t.id)!.find((w) => {
            let rx = patterns.get(w);
            if (!rx) patterns.set(w, (rx = pyRe(`\\b${escapeRe(w)}\\b`)));
            return rx.test(text);
          });
          if (hit) {
            target = t;
            reason = `la descrizione cita ${pyTitle(hit)}`;
            break;
          }
        }
      }
    }
    if (!target && kind in BEFORE_RULES) {
      const next = byStart.find((t) => t.start_date > day && fits(kind, t));
      if (next && daysBetween(day, next.start_date) <= BEFORE_RULES[kind]) {
        const gap = daysBetween(day, next.start_date);
        target = next;
        reason = `${KIND_LABEL[kind]} pagato ${gap} ${gap === 1 ? "giorno" : "giorni"} prima della partenza`;
      }
    }
    if (target) {
      if (!out.has(target.id)) out.set(target.id, []);
      out.get(target.id)!.push({ date: day, description: tx.description, amount: pyRound(-tx.amount, 2), kind: KIND_LABEL[kind], reason });
    }
  }
  return out;
}

function attachTravel(trip: Trip, costs: any[]): Trip {
  const travel = pyRound(fsum(costs.map((c) => c.amount)), 2);
  trip.travel_costs = [...costs].sort(byStr((c) => c.date));
  trip.spend_travel = travel;
  trip.spend = pyRound(trip.spend_on_spot + travel, 2);
  delete trip.country_codes;
  return trip;
}

async function allTrips(geo: CountryNames, repo: MovementRepository, timeline: HomeTimeline, expenses: Expense[]): Promise<Trip[]> {
  const runs = await tripRuns(repo, new Filters(), timeline);
  const pre = await Preloaded.load(repo, runs, expenses);
  const out: Trip[] = [];
  for (const [a, b] of runs) {
    const t = await tripSummary(geo, repo, a, b, timeline, false, pre);
    if (t) out.push(t);
  }
  return out;
}

/** Trips overlapping the period; travel costs are assigned over the whole history. */
/** Every trip with its travel costs. The result does not depend on the period
 * filter, and the Spostamenti page asks for it twice per load (trips and
 * highlights) and again on every period change: it is computed once per
 * isolate and reused while the data it reads is unchanged. */
const tripCache = new Map<string, Promise<Trip[]>>();

const STORED_TRIPS = "_trips_cache";

/** A new isolate starts with an empty memory cache (tests simulate one). */
export const forgetTripsInMemory = () => tripCache.clear();

async function allTripsWithCosts(c: Container, geo: CountryNames, repo: MovementRepository, timeline: HomeTimeline): Promise<Trip[]> {
  const key = await repo.tripsFingerprint();
  let found = tripCache.get(key);
  if (!found) {
    found = (async () => {
      // A cold isolate first tries the copy kept in an internal setting
      // (hidden from the settings API and from run_sql, like all of app_settings).
      try {
        const stored = JSON.parse(await c.settings.get(STORED_TRIPS, "null"));
        if (stored && stored.key === key) return stored.trips as Trip[];
      } catch {
        // unreadable copy: recompute
      }
      const expenses = await expensesOf(new Filters(), repo);
      const all = await allTrips(geo, repo, timeline, expenses);
      const costs = assignTravelCosts(geo, all, expenses);
      const result = all.map((t) => attachTravel(t, costs.get(t.id) ?? []));
      await c.settings.set(STORED_TRIPS, JSON.stringify({ key, trips: result }));
      return result;
    })();
    tripCache.clear();   // only the current data is worth keeping
    tripCache.set(key, found);
    found.catch(() => tripCache.delete(key));
  }
  return structuredClone(await found);
}

async function summaries(c: Container, geo: CountryNames, repo: MovementRepository, f: Filters, timeline: HomeTimeline): Promise<Trip[]> {
  return (await allTripsWithCosts(c, geo, repo, timeline))
    .filter((t) => !((f.dateFrom && t.end_date < f.dateFrom) || (f.dateTo && t.start_date > f.dateTo)));
}

export async function trips(c: Container, f: Filters): Promise<Trip[]> {
  const geo = await geoOf(c);
  const timeline = await homeTimeline(c, await homesOf(c.movements));
  if (!timeline.homes.length) return [];
  return (await summaries(c, geo, c.movements, f, timeline)).sort(byStr((t) => t.start_date, true));
}

export async function tripDetail(c: Container, start: string, end: string): Promise<Trip> {
  [start, end] = validRange(start, end);
  const geo = await geoOf(c);
  const repo = c.movements;
  const timeline = await homeTimeline(c, await homesOf(repo));
  const t = await tripSummary(geo, repo, start, end, timeline, true);
  if (!t) throw new InvalidInput("Nessun viaggio in queste date");
  const expenses = await expensesOf(new Filters(), repo);
  const costs = assignTravelCosts(geo, await allTrips(geo, repo, timeline, expenses), expenses);
  return attachTravel(t, costs.get(t.id) ?? []);
}

const EARTH_KM = 40_075.0;

/** Headline facts for the period; "away" uses the home active on each day. */
export async function highlights(c: Container, f: Filters) {
  const geo = await geoOf(c);
  const names = geo.countryNames();
  const cname = (x: string) => names.get(x) ?? x;
  const repo = c.movements;
  const timeline = await homeTimeline(c, await homesOf(repo));
  const visits = await visitsOf(f, repo);
  const segs = await segmentsOf(f, repo);
  const days = await repo.days(f.dateFrom, f.dateTo);
  const firstSeen = await repo.firstSeenCountries();
  const tripList = timeline.homes.length ? await summaries(c, geo, repo, f, timeline) : [];
  const countryDays = new Map<string, Set<string>>();
  const citySecs = new Map<string, { c: string; city: string; s: number }>();
  let farthest: [number, Visit] | null = null;
  for (const v of visits) {
    if (v.country) {
      if (!countryDays.has(v.country)) countryDays.set(v.country, new Set());
      countryDays.get(v.country)!.add(v.start_date);
    }
    if (v.city && !timeline.atHome(v.start_date, v.lat, v.lon)) {
      const k = JSON.stringify([v.country, v.city]);
      const slot = citySecs.get(k) ?? { c: v.country, city: v.city, s: 0 };
      slot.s += v.duration_s;
      citySecs.set(k, slot);
    }
    const d = timeline.distanceKm(v.start_date, v.lat, v.lon);
    if (d !== null && (farthest === null || d > farthest[0])) farthest = [d, v];
  }
  const km = new Map<string, number>();
  const monthKm = new Map<string, number>();
  for (const s of segs) {
    km.set(s.type, (km.get(s.type) ?? 0) + s.distance_m / 1000);
    const mo = s.start_date.slice(0, 7);
    monthKm.set(mo, (monthKm.get(mo) ?? 0) + s.distance_m / 1000);
  }
  const totalKm = fsum(km.values());
  const longest = maxBy(segs, (s) => s.distance_m) ?? null;
  const away = days.filter((d) => timeline.active(d.date).length && !timeline.atHome(d.date, d.lat, d.lon));
  const abroad = away.filter((d) => d.country && d.country !== timeline.country(d.date));
  const awayCities = desc([...citySecs.values()], (x) => x.s);
  const countries = desc([...countryDays.entries()], (kv) => kv[1].size);
  const newCountries = [...firstSeen.entries()]
    .filter(([, first]) => f.dateFrom && first >= f.dateFrom && (!f.dateTo || first <= f.dateTo))
    .sort(byStr(([, first]) => first)).map(([code]) => code);
  const busiest = maxBy([...monthKm.entries()], (kv) => kv[1]) ?? null;
  const current = timeline.active(f.dateTo || c.clock.today());
  const topTrips = desc(tripList, (t) => t.spend).slice(0, 3);
  const cityKeys = new Set([...citySecs.keys(), ...visits.filter((v) => v.city).map((v) => JSON.stringify([v.country, v.city]))]);
  return {
    home: { city: current.length ? current[0].label : null, country: current.length ? cname(timeline.countryOf(current[0])) : null },
    countries: countryDays.size,
    cities: cityKeys.size,
    km: pyRound(totalKm),
    earth_laps: pyRound(totalKm / EARTH_KM, 2),
    days_away: away.length,
    days_abroad: abroad.length,
    trips: tripList.length,
    modes: desc([...km.entries()], (kv) => kv[1]).slice(0, 5).filter(([, v]) => v >= 1)
      .map(([m, v]) => ({ mode: m, km: pyRound(v), share: totalKm ? pyRound(v / totalKm, 3) : 0 })),
    top_countries: countries.slice(0, 6).map(([code, d]) => ({ country: cname(code), code, days: d.size })),
    new_countries: newCountries.map((code) => ({ country: cname(code), code, first: firstSeen.get(code) })),
    favourite_city: awayCities.length ? { city: awayCities[0].city, country: cname(awayCities[0].c), days: pyRound(awayCities[0].s / 86400, 1) } : null,
    longest_trip: longest ? {
      from: longest.start_city || null, to: longest.end_city || null,
      from_country: longest.start_country ? cname(longest.start_country) : null, to_country: longest.end_country ? cname(longest.end_country) : null,
      mode: longest.type, km: pyRound(longest.distance_m / 1000), date: longest.start_date,
    } : null,
    farthest: farthest ? { city: farthest[1].city || null, country: farthest[1].country ? cname(farthest[1].country) : null,
      km: pyRound(farthest[0]), date: farthest[1].start_date } : null,
    busiest_month: busiest ? { month: busiest[0], km: pyRound(busiest[1]) } : null,
    spend_travel: pyRound(fsum(tripList.map((t) => t.spend)), 2),
    spend_travel_top: topTrips.map((t) => ({ name: t.name, start_date: t.start_date, amount: t.spend })),
  };
}
