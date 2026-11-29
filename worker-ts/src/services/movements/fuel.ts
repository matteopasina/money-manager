/** Fuel reconciliation: monthly car km against fuel spending and the national average price (port of fuel.py). */
import type { Container } from "../../context";
import { InvalidInput } from "../../errors";
import { fsum, pyRe, pyRound } from "../../py";
import { validRange } from "./core";
import { flagged, flagRanges } from "./flags";

const CONSUMPTION_RANGE: [number, number] = [4.0, 9.0];
const ABROAD_UNRELIABLE_SHARE = 0.2;
const FUEL_PATTERN = pyRe("carburant|gasoliner|gasolinera|stazione di servizio|\\beni\\b|\\bagip\\b|repsol|(^|\\s)e\\.\\s?s\\.|\\besso\\b|\\bq8\\b|tamoil", "i");
const FUEL_EXCLUDE = pyRe("\\bbar\\b|bep'?s|caff[eè]|ristor|autogrill", "i");
const FUEL_CATEGORY = "Transport";

export const isFuelPurchase = (d: string | null) => FUEL_PATTERN.test(d || "") && !FUEL_EXCLUDE.test(d || "");

export async function setFuelPrice(c: Container, month: string, eurPerLitre: number) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month || "")) throw new InvalidInput("Mese non valido (formato AAAA-MM)");
  if (!eurPerLitre || eurPerLitre <= 0 || eurPerLitre > 10) throw new InvalidInput("Il prezzo deve essere maggiore di 0 €/l");
  await c.movements.setFuelPrice(month, eurPerLitre);
  return { month, eur_per_litre: eurPerLitre };
}

interface Month {
  month: string; km: number; km_abroad: number; km_excluded: number; spend: number; refunds: number; fills: number; spend_excluded: number;
}

export async function fuelReport(c: Container, excludeFlags = true, year: number | null = null, extraFlags: [string, string][] = []) {
  const repo = c.movements;
  const ranges = excludeFlags ? await flagRanges(repo, extraFlags) : [];
  const home = await repo.homeCountry();
  const prices = new Map((await repo.fuelPrices()).map((r) => [r.month, r.eur_per_litre]));
  const months = new Map<string, Month>();
  const m = (key: string) => {
    let row = months.get(key);
    if (!row) months.set(key, (row = { month: key, km: 0, km_abroad: 0, km_excluded: 0, spend: 0, refunds: 0, fills: 0, spend_excluded: 0 }));
    return row;
  };
  for (const r of await repo.carSegments()) {
    const km = r.distance_m / 1000;
    const row = m(r.start_date.slice(0, 7));
    if (flagged(r.start_date, ranges)) {
      row.km_excluded += km;
      continue;
    }
    row.km += km;
    if (home && r.start_country && r.start_country !== home) row.km_abroad += km;
  }
  for (const r of await repo.categoryPurchases(FUEL_CATEGORY)) {
    if (!isFuelPurchase(r.description)) continue;
    const row = m(r.date.slice(0, 7));
    if (flagged(r.date, ranges)) {
      row.spend_excluded += -r.amount;
      continue;
    }
    if (r.amount < 0) {
      row.spend += -r.amount;
      row.fills += 1;
    } else row.refunds += r.amount;
  }
  const [lo, hi] = CONSUMPTION_RANGE;
  const rows = [];
  for (const key of [...months.keys()].sort()) {
    if (year && !key.startsWith(String(year))) continue;
    const r = months.get(key)!;
    const net = r.spend - r.refunds;
    const price = prices.get(key) ?? null;
    const litres = price && net > 0 ? net / price : null;
    const l100 = litres && r.km >= 1 ? (litres / r.km) * 100 : null;
    const eur100 = net > 0 && r.km >= 1 ? (net / r.km) * 100 : null;
    const checks: string[] = [];
    if (l100 !== null && !(lo <= l100 && l100 <= hi)) checks.push("consumo fuori 4–9 l/100 km");
    if (r.km >= 50 && r.fills === 0) checks.push("km senza rifornimenti");
    if (net > 0 && r.km < 1) checks.push("rifornimenti senza km");
    if (net > 0 && !price) checks.push("prezzo del mese mancante");
    const abroadShare = r.km ? r.km_abroad / r.km : 0;
    rows.push({
      month: key, km: pyRound(r.km, 1), km_excluded: pyRound(r.km_excluded, 1), km_abroad: pyRound(r.km_abroad, 1),
      spend: pyRound(r.spend, 2), refunds: pyRound(r.refunds, 2), net_spend: pyRound(net, 2), spend_excluded: pyRound(r.spend_excluded, 2),
      fills: r.fills, eur_per_litre: price, litres: litres ? pyRound(litres, 1) : null,
      l_per_100km: l100 ? pyRound(l100, 2) : null, eur_per_100km: eur100 ? pyRound(eur100, 2) : null,
      checks, check: checks.length > 0, reliable: abroadShare <= ABROAD_UNRELIABLE_SHARE,
    });
  }
  const years = new Map<string, any>();
  for (const r of rows) {
    const k = r.month.slice(0, 4);
    let y = years.get(k);
    if (!y) years.set(k, (y = { year: k, km: 0, net_spend: 0, litres: 0, fills: 0, months_to_check: 0 }));
    y.km += r.km;
    y.net_spend += r.net_spend;
    y.litres += r.litres || 0;
    y.fills += r.fills;
    y.months_to_check += r.check ? 1 : 0;
  }
  for (const y of years.values()) {
    y.l_per_100km = y.km >= 1 && y.litres ? pyRound((y.litres / y.km) * 100, 2) : null;
    y.eur_per_100km = y.km >= 1 && y.net_spend > 0 ? pyRound((y.net_spend / y.km) * 100, 2) : null;
    y.km = pyRound(y.km, 1);
    y.net_spend = pyRound(y.net_spend, 2);
    y.litres = pyRound(y.litres, 1);
  }
  return {
    months: rows, years: [...years.values()].sort((a, b) => (a.year < b.year ? 1 : -1)),
    exclude_flags: excludeFlags, consumption_range: [...CONSUMPTION_RANGE],
  };
}

/** How fuel totals change if [start, end] were flagged as not-my-car. */
export async function previewTripFlag(c: Container, start: unknown, end: unknown) {
  const [s, e] = validRange(start, end);
  const before = await fuelReport(c, true);
  const after = await fuelReport(c, true, null, [[s, e]]);
  const b = new Map(before.months.map((r) => [r.month, r]));
  const changed = [];
  for (const r of after.months) {
    const old = b.get(r.month);
    if (old && (old.km !== r.km || old.net_spend !== r.net_spend)) {
      changed.push({ month: r.month, km_before: old.km, km_after: r.km, spend_before: old.net_spend, spend_after: r.net_spend,
        l_per_100km_before: old.l_per_100km, l_per_100km_after: r.l_per_100km });
    }
  }
  const total = (rep: typeof before, k: "km" | "net_spend") => pyRound(fsum(rep.months.map((r) => r[k])), 1);
  return { start_date: s, end_date: e, km_before: total(before, "km"), km_after: total(after, "km"),
    spend_before: total(before, "net_spend"), spend_after: total(after, "net_spend"), months: changed };
}
