/** Where home was over time; days farther than its radius from every active
 * home count as travel (port of homes.py). */
import type { Container } from "../../context";
import { InvalidInput } from "../../errors";
import { Geo, haversineKm } from "../../geo";
import type { MovementRepository } from "../../repositories/movements";
import { validRange } from "./core";

export class Home {
  constructor(readonly id: number | null, readonly label: string, readonly lat: number, readonly lon: number, readonly radius_km: number,
              readonly start_date: string | null, readonly end_date: string | null) {}

  active(day: string): boolean {
    return (!this.start_date || day >= this.start_date) && (!this.end_date || day <= this.end_date);
  }

  near(lat: number, lon: number): boolean {
    return haversineKm(this.lat, this.lon, lat, lon) <= this.radius_km;
  }
}

/** Home country/city (most time ever spent) and its time-weighted centre. */
export async function homeOf(repo: MovementRepository) {
  const row = await repo.mostVisitedCity();
  return row ?? { country: await repo.homeCountry(), region: "", city: "", lat: null as number | null, lon: null as number | null };
}

export async function homesOf(repo: MovementRepository): Promise<Home[]> {
  const rows = await repo.homes();
  if (rows.length) return rows.map((r) => new Home(r.id, r.label, r.lat, r.lon, r.radius_km, r.start_date, r.end_date));
  // Nothing configured: the city with most time ever, 30 km around it, forever.
  const h = await homeOf(repo);
  if (h.lat === null || h.lat === undefined) return [];
  return [new Home(null, h.city || "Casa", h.lat, h.lon!, 30.0, null, null)];
}

const HOME_COUNTRIES = "_home_countries";
const coordKey = (h: { lat: number; lon: number }) => `${h.lat},${h.lon}`;

/** The country of each home, reverse-geocoded once and kept in an internal
 * setting, so a cold isolate does not load the full geodata for it. */
export async function homeTimeline(c: Container, homes: Home[]): Promise<HomeTimeline> {
  let stored: Record<string, string> = {};
  try {
    stored = JSON.parse(await c.settings.get(HOME_COUNTRIES, "{}"));
  } catch {
    stored = {};
  }
  const missing = homes.filter((h) => !(coordKey(h) in stored));
  if (missing.length) {
    const geo = await Geo.load(c.resources);
    for (const h of missing) stored[coordKey(h)] = geo.locate(h.lat, h.lon).country;
    await c.settings.set(HOME_COUNTRIES, JSON.stringify(stored));
  }
  return new HomeTimeline(homes, new Map(homes.map((h) => [coordKey(h), stored[coordKey(h)]])));
}

export class HomeTimeline {
  constructor(readonly homes: Home[], private readonly countries: Map<string, string>) {}

  /** A home's country code ("" when unknown). */
  countryOf(h: Home): string {
    return this.countries.get(coordKey(h)) ?? "";
  }

  active(day: string): Home[] {
    return this.homes.filter((h) => h.active(day));
  }

  atHome(day: string, lat: number, lon: number): boolean {
    const act = this.active(day);
    return act.length > 0 && act.some((h) => h.near(lat, lon));
  }

  distanceKm(day: string, lat: number, lon: number): number | null {
    const act = this.active(day);
    return act.length ? Math.min(...act.map((h) => haversineKm(h.lat, h.lon, lat, lon))) : null;
  }

  country(day: string): string {
    const act = this.active(day);
    return act.length ? this.countryOf(act[0]) : "";
  }
}

function validHome(label: string | null, lat: number, lon: number, radiusKm: number, start: string | null, end: string | null) {
  label = (label || "").trim();
  if (!label || [...label].length > 60) throw new InvalidInput("Nome della casa mancante o troppo lungo");
  if (!(-90 <= lat && lat <= 90 && -180 <= lon && lon <= 180)) throw new InvalidInput("Coordinate non valide");
  if (!(0 < radiusKm && radiusKm <= 300)) throw new InvalidInput("Il raggio deve essere tra 0 e 300 km");
  start = start || null;
  end = end || null;
  if (start && end) [start, end] = validRange(start, end);
  else for (const d of [start, end]) if (d) validRange(d, d);
  return [label, lat, lon, radiusKm, start, end] as [string, number, number, number, string | null, string | null];
}

const homeOut = (id: number, v: ReturnType<typeof validHome>) =>
  ({ id, label: v[0], lat: v[1], lon: v[2], radius_km: v[3], start_date: v[4], end_date: v[5] });

export async function createHome(c: Container, label: string, lat: number, lon: number, radiusKm = 30, start: string | null = null, end: string | null = null) {
  const v = validHome(label, lat, lon, radiusKm, start, end);
  return homeOut(await c.movements.createHome(v), v);
}

export async function updateHome(c: Container, id: number, label: string, lat: number, lon: number, radiusKm: number, start: string | null, end: string | null) {
  const v = validHome(label, lat, lon, radiusKm, start, end);
  return (await c.movements.updateHome(id, v)) ? homeOut(id, v) : null;
}
