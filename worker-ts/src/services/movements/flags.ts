/** Trip flags: date ranges whose car km are not the user's own car, and suggestions for them (port of flags.py). */
import type { Container } from "../../context";
import { fsum, pyRound } from "../../py";
import type { MovementRepository } from "../../repositories/movements";
import { daysBetween, validRange } from "./core";
import { geoOf } from "./map";

export async function createTripFlag(c: Container, start: unknown, end: unknown, note: string | null = "") {
  const [s, e] = validRange(start, end);
  const n = [...(note || "").trim()].slice(0, 200).join("");
  const id = await c.movements.createTripFlag(s, e, n, c.clock.nowIso());
  return { id, start_date: s, end_date: e, note: n };
}

export async function updateTripFlag(c: Container, id: number, start: unknown, end: unknown, note: string | null = "") {
  const [s, e] = validRange(start, end);
  const n = [...(note || "").trim()].slice(0, 200).join("");
  if (!(await c.movements.updateTripFlag(id, s, e, n))) return null;
  return { id, start_date: s, end_date: e, note: n };
}

export async function flagRanges(repo: MovementRepository, extra: [string, string][] = []): Promise<[string, string][]> {
  return [...await repo.flagRanges(), ...extra];
}

export const flagged = (d: string, ranges: [string, string][]): boolean => ranges.some(([a, b]) => a <= d && d <= b);

/** Runs of days abroad with car km: likely rental cars, taxis or lifts (suggestions only). */
export async function suggestTripFlags(c: Container, minKm = 30.0, gapDays = 2) {
  const repo = c.movements;
  const home = await repo.homeCountry();
  if (!home) return [];
  const abroad = await repo.daysAbroad(home);
  const carKm = new Map<string, number>();
  for (const r of await repo.carSegments()) carKm.set(r.start_date, (carKm.get(r.start_date) ?? 0) + r.distance_m / 1000);
  const existing = await flagRanges(repo);
  const runs: { start_date: string; end_date: string; country: string }[] = [];
  for (const d of [...abroad.keys()].sort()) {
    const cur = runs.at(-1);
    if (cur && daysBetween(cur.end_date, d) <= gapDays + 1 && cur.country === abroad.get(d)) cur.end_date = d;
    else runs.push({ start_date: d, end_date: d, country: abroad.get(d)! });
  }
  const names = (await geoOf(c)).countryNames();
  const out = [];
  for (const run of runs) {
    const km = fsum([...carKm.entries()].filter(([d]) => run.start_date <= d && d <= run.end_date).map(([, v]) => v));
    if (km < minKm) continue;
    if (existing.some(([a, b]) => !(b < run.start_date || a > run.end_date))) continue;
    const cname = names.get(run.country) ?? run.country;
    out.push({ ...run, country_name: cname, km_car: pyRound(km, 1), note: `Auto non mia in ${cname} (noleggio/taxi?)` });
  }
  return out.sort((a, b) => (a.start_date < b.start_date ? 1 : a.start_date > b.start_date ? -1 : 0));
}
