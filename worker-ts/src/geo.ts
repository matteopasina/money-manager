/** Offline reverse geocoding: point → (country, region, city), from the
 * bundled Natural Earth countries and GeoNames cities15000 (port of backend/geo.py).
 * No network calls: movement coordinates never leave the Worker. */
import { COUNTRY_NAMES } from "./generated/countryNames";
import { pyRound } from "./py";
import type { ResourceLoader } from "./resources";

export const CITY_MAX_KM = 40;
const CELL = 1;

export interface Place {
  country: string;
  region: string;
  city: string;
}

interface City {
  name: string;
  lat: number;
  lon: number;
  country: string;
  region: string;
  population: number;
}

type Ring = number[][];
type Poly = Ring[];

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const p1 = lat1 * rad;
  const p2 = lat2 * rad;
  const dp = p2 - p1;
  const dl = (lon2 - lon1) * rad;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 6371.0 * 2 * Math.asin(Math.min(1.0, Math.sqrt(a)));
}

const cellKey = (lat: number, lon: number) => `${Math.floor(lat / CELL)}:${Math.floor(lon / CELL)}`;

export function pointInRing(lon: number, lat: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

async function gunzip(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const reach = (population: number) => Math.min(15.0, 3.0 * Math.sqrt(Math.max(population, 0) / 100_000));

/** The dataset, loaded once per isolate. */
export class Geo {
  private constructor(private readonly cities: Map<string, City[]>, readonly countries: any,
                      private readonly polys: [string, [number, number, number, number], Poly[]][]) {}

  private static loading = new WeakMap<ResourceLoader, Promise<Geo>>();
  private readonly located = new Map<string, Place>();
  private names?: Map<string, string>;
  private namesEn?: Map<string, string>;

  static load(resources: ResourceLoader): Promise<Geo> {
    let geo = Geo.loading.get(resources);
    if (!geo) {
      geo = Geo.build(resources);
      Geo.loading.set(resources, geo);
    }
    return geo;
  }

  private static async build(resources: ResourceLoader): Promise<Geo> {
    const index = new Map<string, City[]>();
    const raw = await resources.readBytes("cities15000.tsv.gz");
    if (raw) {
      const lines = new TextDecoder().decode(await gunzip(raw)).split(/\r\n|\n|\r/);
      if (lines.at(-1) === "") lines.pop();
      for (const line of lines.slice(1)) {
        const [name, lat, lon, cc, region, pop] = line.split("\t");
        const city = { name, lat: Number(lat), lon: Number(lon), country: cc, region, population: Number(pop || 0) };
        const k = cellKey(city.lat, city.lon);
        if (!index.has(k)) index.set(k, []);
        index.get(k)!.push(city);
      }
    }
    const geoBytes = await resources.readBytes("countries.geojson");
    const countries = geoBytes ? JSON.parse(new TextDecoder().decode(geoBytes)) : { type: "FeatureCollection", features: [] };
    const polys: [string, [number, number, number, number], Poly[]][] = [];
    for (const f of countries.features) {
      const iso = f.properties.iso || "";
      if (!iso || iso === "-99") continue;
      const g = f.geometry;
      const ps: Poly[] = g.type === "MultiPolygon" ? g.coordinates : [g.coordinates];
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const poly of ps) {
        for (const [x, y] of poly[0]) {
          x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
        }
      }
      polys.push([iso, [x0, y0, x1, y1], ps]);
    }
    return new Geo(index, countries, polys);
  }

  available(): boolean {
    return this.cities.size > 0 && this.polys.length > 0;
  }

  countryNames(): Map<string, string> {
    this.names ??= new Map(this.countries.features.filter((f: any) => f.properties.iso).map((f: any) => [f.properties.iso, f.properties.name]));
    return this.names;
  }

  countryNamesEn(): Map<string, string> {
    this.namesEn ??= new Map(this.countries.features.filter((f: any) => f.properties.iso)
      .map((f: any) => [f.properties.iso, f.properties.name_en || f.properties.name]));
    return this.namesEn;
  }

  countryAt(lat: number, lon: number): string {
    for (const [iso, [x0, y0, x1, y1], polys] of this.polys) {
      if (!(x0 <= lon && lon <= x1 && y0 <= lat && lat <= y1)) continue;
      for (const poly of polys) {
        if (pointInRing(lon, lat, poly[0]) && !poly.slice(1).some((hole) => pointInRing(lon, lat, hole))) return iso;
      }
    }
    return "";
  }

  nearestCity(lat: number, lon: number, maxKm = CITY_MAX_KM, country = ""): City | null {
    if (!this.cities.size) return null;
    const ci = Math.floor(lat / CELL);
    const cj = Math.floor(lon / CELL);
    let best: City | null = null;
    let bestScore = Infinity;
    for (const di of [-1, 0, 1]) {
      for (const dj of [-1, 0, 1]) {
        for (const c of this.cities.get(`${ci + di}:${cj + dj}`) ?? []) {
          if (country && c.country !== country) continue;
          const d = haversineKm(lat, lon, c.lat, c.lon);
          if (d > maxKm) continue;
          // Big cities "pull" points from a wider radius than small towns.
          const score = d - reach(c.population);
          if (score < bestScore) {
            best = c;
            bestScore = score;
          }
        }
      }
    }
    return best;
  }

  private locateRounded(lat: number, lon: number): Place {
    const city = this.nearestCity(lat, lon);
    const country = this.countryAt(lat, lon);
    if (city && (!country || city.country === country)) return { country: city.country, region: city.region, city: city.name };
    if (country) {
      // Polygon and nearest city disagree (borders, coarse coastline): trust the polygon.
      const local = this.nearestCity(lat, lon, CITY_MAX_KM, country);
      return local ? { country, region: local.region, city: local.name } : { country, region: "", city: "" };
    }
    if (city) return { country: city.country, region: city.region, city: city.name };
    return { country: "", region: "", city: "" };
  }

  locate(lat: number | null, lon: number | null): Place {
    if (lat === null || lon === null) return { country: "", region: "", city: "" };
    // ~1 km rounding: plenty for city level and makes the cache effective.
    const rl = pyRound(lat, 2);
    const ro = pyRound(lon, 2);
    const k = `${rl},${ro}`;
    let p = this.located.get(k);
    if (!p) {
      p = this.locateRounded(rl, ro);
      if (this.located.size > 200_000) this.located.clear();
      this.located.set(k, p);
    }
    return p;
  }

  /** Case-insensitive substring search, prefix matches and big cities first. */
  searchCities(query: string, limit = 8) {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    const hits: City[] = [];
    for (const cell of this.cities.values()) for (const c of cell) if (c.name.toLowerCase().includes(q)) hits.push(c);
    hits.sort((a, b) => Number(!a.name.toLowerCase().startsWith(q)) - Number(!b.name.toLowerCase().startsWith(q)) || b.population - a.population);
    const names = this.countryNames();
    return hits.slice(0, limit).map((c) => ({ name: c.name, region: c.region, country: names.get(c.country) ?? c.country, lat: c.lat, lon: c.lon }));
  }
}


/** What most movement views need: country names. Bundled (8 KB), so they never
 * pay for parsing the 2 MB of borders and cities a cold isolate would load. */
export interface CountryNames {
  countryNames(): Map<string, string>;
  countryNamesEn(): Map<string, string>;
}

const NAMES = new Map(Object.entries(COUNTRY_NAMES).map(([iso, [name]]) => [iso, name]));
const NAMES_EN = new Map(Object.entries(COUNTRY_NAMES).map(([iso, [, en]]) => [iso, en]));

export class GeoLite implements CountryNames {
  constructor(private readonly resources: ResourceLoader) {}

  countryNames() {
    return NAMES;
  }

  countryNamesEn() {
    return NAMES_EN;
  }

  /** The offline dataset is bundled (it is checked, not parsed). */
  async available(): Promise<boolean> {
    return (await this.resources.readBytes("cities15000.tsv.gz")) !== null && (await this.resources.readBytes("countries.geojson")) !== null;
  }

  /** The full dataset, for reverse geocoding, city search and borders. */
  full(): Promise<Geo> {
    return Geo.load(this.resources);
  }
}
