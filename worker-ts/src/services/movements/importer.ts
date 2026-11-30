/** Import a Google Timeline (on-device export) into the movement tables (port
 * of importer.py). The export is streamed: only `semanticSegments` entries are
 * parsed, one at a time, so `rawSignals`/`timelinePath` never load in memory.
 * Re-importing the same file is a no-op. Coordinates are never logged. */
import type { Container } from "../../context";
import { InvalidInput } from "../../errors";
import { type Geo, haversineKm } from "../../geo";
import { pyFloat, pyRound } from "../../py";
import { geoOf } from "./map";

const KEY_RE = /"semanticSegments"\s*:\s*\[/;

/** Each element of the top-level `semanticSegments` array, read incrementally from text chunks. */
export async function* iterSemanticSegments(chunks: AsyncIterable<string>): AsyncGenerator<unknown> {
  const it = chunks[Symbol.asyncIterator]();
  let buf = "";
  let eof = false;
  const more = async () => {
    if (eof) return false;
    const { value, done } = await it.next();
    if (done) {
      eof = true;
      return false;
    }
    buf += value;
    return true;
  };
  for (;;) {
    const m = KEY_RE.exec(buf);
    if (m) {
      buf = buf.slice(m.index + m[0].length);
      break;
    }
    if (!(await more())) throw new InvalidInput("Il file non contiene 'semanticSegments': non è un export della Timeline di Google.");
    if (buf.length > 4 << 20) buf = buf.slice(-64);
  }
  let pos = 0;
  for (;;) {
    for (;;) {
      while (pos < buf.length && " \t\r\n,".includes(buf[pos])) pos++;
      if (pos < buf.length) break;
      buf = "";
      pos = 0;
      if (!(await more())) throw new InvalidInput("File troncato: l'array 'semanticSegments' non si chiude.");
    }
    if (buf[pos] === "]") return;
    // Find where this element ends (strings and nesting aware), reading more when needed.
    let end = -1;
    for (;;) {
      end = elementEnd(buf, pos);
      if (end >= 0 || !(await more())) break;
    }
    let obj: unknown;
    try {
      if (end < 0) throw new Error("incomplete");
      obj = JSON.parse(buf.slice(pos, end));
    } catch {
      throw new InvalidInput("JSON non valido dentro 'semanticSegments'.");
    }
    yield obj;
    pos = end;
    if (pos > 1 << 20) {
      buf = buf.slice(pos);
      pos = 0;
    }
  }
}

/** Index just past the JSON value starting at `pos`, or -1 when the buffer ends first. */
function elementEnd(s: string, pos: number): number {
  const open = s[pos];
  if (open !== "{" && open !== "[" && open !== '"') {
    for (let i = pos; i < s.length; i++) if (s[i] === "," || s[i] === "]" || " \t\r\n".includes(s[i])) return i;
    return -1;
  }
  let depth = 0;
  let inStr = false;
  for (let i = pos; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (ch === "\\") i++;
      else if (ch === '"') {
        inStr = false;
        if (depth === 0) return i + 1;
      }
    } else if (ch === '"') inStr = true;
    else if (ch === "{" || ch === "[") depth++;
    else if (ch === "}" || ch === "]") {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

/** '12.3°, 45.6°' → [12.3, 45.6]; also 'geo:12.3,45.6'. */
export function parseLatLng(value: unknown): [number, number] | null {
  if (typeof value !== "string") return null;
  const parts = value.replace(/geo:/g, "").replace(/°/g, "").split(",").map((p) => p.trim());
  if (parts.length !== 2) return null;
  let lat: number;
  let lon: number;
  try {
    lat = pyFloat(parts[0]);
    lon = pyFloat(parts[1]);
  } catch {
    return null;
  }
  if (!(-90 <= lat && lat <= 90 && -180 <= lon && lon <= 180)) return null;
  return [lat, lon];
}

/** datetime.fromisoformat: [absolute ms, local wall-clock ms]. */
function dt(value: unknown): [number, number] {
  if (typeof value !== "string") throw new TypeError("not a string");
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,6}))?)?(Z|[+-]\d{2}:?\d{2}(?::?\d{2})?)?$/.exec(value);
  if (!m) throw new RangeError(`Invalid isoformat string: '${value}'`);
  const [, y, mo, d, h, mi, s = "0", frac = "0", tz] = m;
  const wall = Date.UTC(+y, +mo - 1, +d, +h, +mi, +s) + Number(frac.padEnd(6, "0")) / 1000;
  const check = new Date(wall);
  if (check.getUTCDate() !== +d || +h > 23 || +mi > 59 || +s > 59) throw new RangeError("out of range");
  let offset = 0;
  if (tz && tz !== "Z") {
    const digits = tz.slice(1).replace(/:/g, "");
    offset = (tz[0] === "-" ? -1 : 1) * ((+digits.slice(0, 2) * 60 + +digits.slice(2, 4)) * 60_000 + +(digits.slice(4, 6) || 0) * 1000);
  }
  return [wall - offset, wall];
}

const MAX_KMH: Record<string, number> = { WALKING: 12, RUNNING: 25, CYCLING: 60, IN_BUS: 140, IN_TRAM: 80, IN_SUBWAY: 110,
  IN_TRAIN: 360, IN_FERRY: 80, SAILING: 40, SKIING: 120, FLYING: 1100 };
const DEFAULT_MAX_KMH = 220;
const ROAD_FACTOR = 1.3;

/** The reported distance if believable (speed only), else a straight-line estimate. */
export function plausibleDistanceM(mode: string, reported: number, straight: number, durationS: number): number {
  const maxKmh = MAX_KMH[mode] ?? DEFAULT_MAX_KMH;
  const hours = Math.max(durationS, 60) / 3600;
  if (reported / 1000 / hours <= maxKmh) return reported;
  return Math.min(straight * (mode === "FLYING" ? 1.0 : ROAD_FACTOR), maxKmh * hours * 1000);
}

class Stats {
  read = 0;
  imported_segments = 0;
  imported_visits = 0;
  duplicates = 0;
  discarded = 0;
  corrected = 0;
  reasons: Record<string, number> = {};

  skip(reason: string) {
    this.discarded++;
    this.reasons[reason] = (this.reasons[reason] ?? 0) + 1;
  }

  asDict() {
    return { read: this.read, imported: this.imported_segments + this.imported_visits, imported_segments: this.imported_segments,
      imported_visits: this.imported_visits, duplicates: this.duplicates, corrected_distances: this.corrected,
      discarded: this.discarded, discarded_reasons: this.reasons };
  }
}

type J = Record<string, any>;
const obj = (v: unknown): J => (v && typeof v === "object" && !Array.isArray(v) ? v as J : {});

function segmentRow(geo: Geo, seg: J, stats: Stats): ["segment" | "visit", unknown[]] | null {
  let start: number;
  let end: number;
  try {
    if (!("startTime" in seg) || !("endTime" in seg)) throw new Error();
    [start] = dt(seg.startTime);
    [end] = dt(seg.endTime);
  } catch {
    stats.skip("orari mancanti");
    return null;
  }
  const duration = Math.max(0, Math.trunc((end - start) / 1000));
  const common = [seg.startTime, seg.endTime, seg.startTime.slice(0, 10), duration];
  if ("activity" in seg) {
    const act = obj(seg.activity);
    const a = parseLatLng(obj(act.start).latLng);
    const b = parseLatLng(obj(act.end).latLng);
    const mode = String(obj(act.topCandidate).type || "UNKNOWN").toUpperCase();
    if (!a || !b) {
      stats.skip("attività senza coordinate");
      return null;
    }
    const straight = haversineKm(a[0], a[1], b[0], b[1]) * 1000;
    let distance = act.distanceMeters;
    if (typeof distance !== "number" || distance < 0) distance = straight;
    const fixed = plausibleDistanceM(mode, distance, straight, duration);
    if (fixed !== distance) stats.corrected++;
    const pa = geo.locate(a[0], a[1]);
    const pb = geo.locate(b[0], b[1]);
    return ["segment", [...common, mode, fixed, a[0], a[1], b[0], b[1], pa.country, pa.region, pa.city, pb.country, pb.region, pb.city]];
  }
  if ("visit" in seg) {
    const visit = obj(seg.visit);
    if (Math.trunc(Number(visit.hierarchyLevel || 0)) > 0) {
      // A nested sub-visit inside a parent visit: counting it would double the time.
      stats.skip("visita annidata");
      return null;
    }
    const cand = obj(visit.topCandidate);
    const p = parseLatLng(obj(cand.placeLocation).latLng);
    if (!p) {
      stats.skip("visita senza coordinate");
      return null;
    }
    const semantic = String(cand.semanticType || "UNKNOWN").toUpperCase();
    const pl = geo.locate(p[0], p[1]);
    return ["visit", [...common, p[0], p[1], semantic, pl.country, pl.region, pl.city]];
  }
  stats.skip("timelinePath / altro");
  return null;
}

/** Stream-import a Timeline export. Returns read/imported/discarded counts. */
export async function importTimeline(c: Container, chunks: AsyncIterable<string>, batchSize = 2000) {
  const geo = await (await geoOf(c)).full();
  const repo = c.movements;
  const stats = new Stats();
  const segs: unknown[][] = [];
  const visits: unknown[][] = [];
  const flush = async () => {
    if (segs.length) {
      const n = await repo.addSegments(segs as never);
      stats.imported_segments += n;
      stats.duplicates += segs.length - n;
      segs.length = 0;
    }
    if (visits.length) {
      const n = await repo.addVisits(visits as never);
      stats.imported_visits += n;
      stats.duplicates += visits.length - n;
      visits.length = 0;
    }
  };
  for await (const seg of iterSemanticSegments(chunks)) {
    stats.read++;
    if (!seg || typeof seg !== "object" || Array.isArray(seg)) {
      stats.skip("elemento non valido");
      continue;
    }
    const row = segmentRow(geo, seg as J, stats);
    if (!row) continue;
    (row[0] === "segment" ? segs : visits).push(row[1]);
    if (segs.length + visits.length >= batchSize) await flush();
  }
  await flush();
  await sanitizeDistances(c);   // also repairs rows imported before this check existed
  await rebuildDays(c);
  return stats.asDict();
}

/** Fix implausible distances already stored (idempotent). */
async function sanitizeDistances(c: Container): Promise<number> {
  const changed: [number, number][] = [];
  for (const r of await c.movements.segmentGeometry()) {
    const straight = haversineKm(r.start_lat, r.start_lon, r.end_lat, r.end_lon) * 1000;
    const fixed = plausibleDistanceM(r.type, r.distance_m, straight, r.duration_s);
    if (Math.abs(fixed - r.distance_m) > 1) changed.push([fixed, r.id]);
  }
  await c.movements.setDistances(changed);
  return changed.length;
}

/** (local date, seconds) pieces of an interval, on its own local clock. */
function* splitByDay(startWall: number, endWall: number): Generator<[string, number]> {
  let cur = startWall;
  while (cur < endWall) {
    const midnight = Math.floor(cur / 86400_000) * 86400_000 + 86400_000;
    const next = Math.min(endWall, midnight);
    yield [new Date(cur).toISOString().slice(0, 10), (next - cur) / 1000];
    cur = next;
  }
}

/** Recompute movement_days: for each local date, the ≈100 m place where most time was spent. */
async function rebuildDays(c: Container): Promise<void> {
  const perDay = new Map<string, Map<string, [number, number, number, string, string, string]>>();
  for (const r of await c.movements.visitSpans()) {
    const lat = pyRound(r.lat, 3);
    const lon = pyRound(r.lon, 3);
    const key = `${lat},${lon}`;
    for (const [day, secs] of splitByDay(dt(r.start_time)[1], dt(r.end_time)[1])) {
      let places = perDay.get(day);
      if (!places) perDay.set(day, (places = new Map()));
      let slot = places.get(key);
      if (!slot) places.set(key, (slot = [0, lat, lon, r.country, r.region, r.city]));
      slot[0] += secs;
    }
  }
  const rows = [];
  for (const [day, places] of perDay) {
    let best: [number, number, number, string, string, string] | null = null;
    for (const slot of places.values()) if (!best || slot[0] > best[0]) best = slot;
    const [secs, lat, lon, country, region, city] = best!;
    rows.push([day, lat, lon, country, region, city, Math.trunc(secs)]);
  }
  await c.movements.replaceDays(rows);
}
