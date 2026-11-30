/** Spostamenti: importer, offline geo, aggregations, spending by day, fuel,
 * trip flags, homes and trips. Invented points near public city centres only. */
import { describe, expect, it } from "vitest";
import { Geo } from "../src/geo";
import { InvalidInput } from "../src/errors";
import { groupKey, isPlaceSpending, levelForZoom, levelOfKey, validRange, Filters } from "../src/services/movements/core";
import { createTripFlag, suggestTripFlags } from "../src/services/movements/flags";
import { fuelReport, isFuelPurchase, previewTripFlag, setFuelPrice } from "../src/services/movements/fuel";
import { createHome, updateHome } from "../src/services/movements/homes";
import { importTimeline, iterSemanticSegments, parseLatLng, plausibleDistanceM } from "../src/services/movements/importer";
import { arcDetail, geoOf, groupDetail, mapView, routes, selection } from "../src/services/movements/map";
import { getFuelReport, getMovementSummary, getTripFlagSuggestions } from "../src/services/movements/tools";
import { highlights, tripDetail, trips } from "../src/services/movements/travel";
import { getSchema, runSql } from "../src/tools/finance";
import { HANDLERS } from "../src/tools/catalog";
import { TOOL_SCHEMAS } from "../src/data/toolSchemas";
import { MCP_TOOLS } from "../src/data/mcpTools";
import { type Fresh, fresh } from "./helpers";

type P = [number, number];
const MILANO: P = [45.4650, 9.1880];
const MILANO_B: P = [45.4800, 9.2100];
const ROMA: P = [41.9000, 12.4900];
const OSLO: P = [59.9130, 10.7500];
const MADRID: P = [40.4170, -3.7030];
const ll = (p: P) => `${p[0]}${"°"}, ${p[1]}${"°"}`;

const visit = (start: string, end: string, p: P, semantic = "UNKNOWN", level = 0) => ({ startTime: start, endTime: end, visit: {
  hierarchyLevel: level, probability: 0.9, topCandidate: { placeId: "synthetic", semanticType: semantic, probability: 0.9, placeLocation: { latLng: ll(p) } } } });
const activity = (start: string, end: string, a: P, b: P, mode: string, meters: number) => ({ startTime: start, endTime: end, activity: {
  start: { latLng: ll(a) }, end: { latLng: ll(b) }, distanceMeters: meters, topCandidate: { type: mode, probability: 0.9 } } });
const pathOnly = (start: string, end: string, p: P) => ({ startTime: start, endTime: end, ["timeline" + "Path"]: [{ point: ll(p), time: start }] });
const timeline = (segments: unknown[]) => JSON.stringify({ ["semantic" + "Segments"]: segments, ["raw" + "Signals"]: Array(5).fill({ position: { LatLng: ll(ROMA) } }),
  userLocationProfile: { frequentPlaces: [] } }, null, 2);

const BASE = [
  visit("2026-02-28T08:00:00.000+01:00", "2026-03-01T20:00:00.000+01:00", MILANO, "HOME"),
  activity("2026-03-02T07:00:00.000+01:00", "2026-03-02T13:00:00.000+01:00", MILANO, ROMA, "IN_PASSENGER_VEHICLE", 575_000),
  visit("2026-03-02T09:00:00.000+01:00", "2026-03-02T10:00:00.000+01:00", MILANO_B, "WORK"),
  visit("2026-03-02T14:00:00.000+01:00", "2026-03-02T23:00:00.000+01:00", ROMA),
  visit("2026-03-02T14:30:00.000+01:00", "2026-03-02T15:00:00.000+01:00", ROMA, "UNKNOWN", 1),
  pathOnly("2026-03-02T07:00:00.000+01:00", "2026-03-02T09:00:00.000+01:00", MILANO),
  activity("2026-03-03T10:00:00.000+01:00", "2026-03-03T10:20:00.000+01:00", ROMA, ROMA, "WALKING", 1_200),
  activity("2026-03-05T08:00:00.000+01:00", "2026-03-05T11:00:00.000+01:00", ROMA, OSLO, "FLYING", 2_000_000),
  visit("2026-03-05T13:00:00.000+01:00", "2026-03-06T13:00:00.000+01:00", OSLO),
  activity("2026-03-06T09:00:00.000+01:00", "2026-03-06T11:00:00.000+01:00", OSLO, OSLO, "IN_PASSENGER_VEHICLE", 80_000),
];

async function* chunks(text: string, size = 1 << 16) {
  for (let i = 0; i < text.length; i += size) yield text.slice(i, i + size);
}
const load = (f: Fresh, segs: unknown[] = BASE) => importTimeline(f.c, chunks(timeline(segs)));
async function imported() {
  const f = await fresh();
  const stats = await load(f);
  return { ...f, stats };
}
async function tx(f: Fresh, date: string, desc: string, amount: number, category: string, valueDate: string | null = null) {
  const acc = (await f.c.accounts.all()).find((a) => a.name === "Conto")?.id ?? await f.account("Conto", "EUR", "liquid");
  await f.c.transactions.insert([{ account_id: acc, date, value_date: valueDate, description: desc, amount, amount_base: amount, category }]);
}
const homes = async (f: Fresh) => {
  await createHome(f.c, "Milano", MILANO[0], MILANO[1], 20, null, "2026-03-03");
  await createHome(f.c, "Roma", ROMA[0], ROMA[1], 20, "2026-03-04", null);
};
const invalid = async (p: Promise<unknown> | (() => unknown)) => {
  try {
    await (typeof p === "function" ? p() : p);
  } catch (err) {
    return err instanceof InvalidInput;
  }
  return false;
};

describe("importer", () => {
  it("parses latLng formats", () => {
    expect(parseLatLng("12.3°, 45.6°")).toEqual([12.3, 45.6]);
    expect(parseLatLng("geo:12.3,45.6")).toEqual([12.3, 45.6]);
    expect(parseLatLng("not a point")).toBeNull();
    expect(parseLatLng("95°, 9°")).toBeNull();
  });

  it("streams tiny chunks and stops before rawSignals", async () => {
    const text = `${timeline(BASE)}GARBAGE AFTER THE ARRAY IS NEVER READ`;
    let consumed = 0;
    async function* counted() {
      for await (const c of chunks(text, 37)) {
        consumed += c.length;
        yield c;
      }
    }
    const items = [];
    for await (const item of iterSemanticSegments(counted())) items.push(item);
    expect(items.length).toBe(BASE.length);
    expect(consumed).toBeLessThan(text.length);
  });

  it("rejects other files", async () => {
    expect(await invalid((async () => {
      for await (const _ of iterSemanticSegments(chunks('{"foo": []}'))) void _;
    })())).toBe(true);
  });

  it("counts, discards and is idempotent", async () => {
    const f = await imported();
    expect([f.stats.read, f.stats.imported_segments, f.stats.imported_visits, f.stats.discarded]).toEqual([BASE.length, 4, 4, 2]);
    expect(f.stats.discarded_reasons).toEqual({ "visita annidata": 1, "timelinePath / altro": 1 });
    const again = await load(f);
    expect([again.imported, again.duplicates]).toEqual([0, 8]);
    expect((await f.w.sql<{ n: number }>("SELECT COUNT(*) n FROM movement_segments"))[0].n).toBe(4);
  });

  it("picks the place of most time per day and splits overnight visits", async () => {
    const f = await imported();
    const days = Object.fromEntries((await f.w.sql<any>("SELECT * FROM movement_days")).map((r) => [r.date, r]));
    expect(days["2026-03-02"].city).not.toBe(days["2026-03-01"].city);
    expect(days["2026-03-02"].country).toBe("IT");
    expect([days["2026-03-05"].seconds, days["2026-03-06"].seconds, days["2026-03-06"].country]).toEqual([11 * 3600, 13 * 3600, "NO"]);
  });

  it("replaces impossible distances, also on rows imported earlier", async () => {
    const f = await fresh();
    const stats = await load(f, [activity("2016-01-19T10:00:00.000+01:00", "2016-01-19T10:25:00.000+01:00", MILANO, MILANO_B, "IN_PASSENGER_VEHICLE", 5_140_000),
      activity("2016-01-20T10:00:00.000+01:00", "2016-01-20T16:00:00.000+01:00", MILANO, ROMA, "IN_PASSENGER_VEHICLE", 575_000)]);
    expect(stats.corrected_distances).toBe(1);
    const km = (await f.w.sql<{ d: number }>("SELECT distance_m d FROM movement_segments ORDER BY start_time")).map((r) => r.d / 1000);
    expect(km[0]).toBeLessThan(10);
    expect(km[1]).toBe(575);
    await f.w.sql("UPDATE movement_segments SET distance_m = 5140000 WHERE start_date = '2016-01-19'");
    await load(f, []);
    expect((await f.w.sql<{ d: number }>("SELECT distance_m d FROM movement_segments WHERE start_date = '2016-01-19'"))[0].d).toBeLessThan(10_000);
  });

  it("keeps plausible long flights and loops", () => {
    expect(plausibleDistanceM("FLYING", 2_000_000, 1_950_000, 3 * 3600)).toBe(2_000_000);
    expect(plausibleDistanceM("WALKING", 50_000, 1_000, 1800)).toBeCloseTo(1300);
    expect(plausibleDistanceM("IN_PASSENGER_VEHICLE", 80_000, 0, 7200)).toBe(80_000);
  });
});

describe("geo and grouping", () => {
  it("geocodes offline", async () => {
    const f = await fresh();
    const geo = await (await geoOf(f.c)).full();
    expect(geo.available()).toBe(true);
    const milano = geo.locate(...MILANO);
    expect([milano.country, milano.region, milano.city.includes("Milan")]).toEqual(["IT", "Lombardy", true]);
    expect([geo.locate(...OSLO).country, geo.locate(...MADRID).country]).toEqual(["NO", "ES"]);
    expect(geo.locate(0, -30)).toEqual({ country: "", region: "", city: "" });
  });

  it("bundled country names agree with the borders file", async () => {
    const f = await fresh();
    const full = await Geo.load(f.c.resources);
    const lite = await geoOf(f.c);
    expect(lite.countryNames()).toEqual(full.countryNames());
    expect(lite.countryNamesEn()).toEqual(full.countryNamesEn());
  });

  it("falls back to a grid without names, and picks a level per zoom", async () => {
    const f = await fresh();
    const [key, name] = groupKey(await geoOf(f.c), "region", "", "", "", 10.2, 20.7);
    expect([key, name, levelOfKey(key)]).toEqual(["cell:region:10:20", "Zona senza nome", "region"]);
    expect([1, 4, 7, 12].map(levelForZoom)).toEqual(["country", "region", "city", "place"]);
  });
});

describe("aggregations", () => {
  it("aggregates countries with arcs for long trips", async () => {
    const f = await imported();
    const view: any = await mapView(f.c, "country", new Filters());
    const by = Object.fromEntries(view.bubbles.map((b: any) => [b.key, b]));
    expect(Object.keys(by).sort()).toEqual(["country:IT", "country:NO"]);
    const it_ = by["country:IT"];
    expect([it_.visits, it_.seconds, it_.km_by_mode.IN_PASSENGER_VEHICLE, it_.km_by_mode.FLYING, it_.first, it_.last])
      .toEqual([3, (36 + 1 + 9) * 3600, 575, 2000, "2026-02-28", "2026-03-05"]);
    expect(by["country:NO"].name).toBe("Norvegia");
    expect(view.arcs.length).toBe(2);
    expect(view.arcs.every((a: any) => a.trips === 1)).toBe(true);
  });

  it("aggregates regions, cities in a box and places", async () => {
    const f = await imported();
    const regions = new Set(((await mapView(f.c, "region", new Filters())) as any).bubbles.map((b: any) => b.name));
    expect(regions.has("Lombardy") && regions.has("Lazio")).toBe(true);
    const cities: any[] = ((await mapView(f.c, "city", new Filters({ bbox: [8, 44, 10, 46] }))) as any).bubbles;
    expect([cities.length, cities[0].visits]).toEqual([1, 2]);
    const place: any = await mapView(f.c, "place", new Filters({ bbox: [9, 45, 9.5, 46] }));
    expect(new Set(place.places.map((p: any) => p.key))).toEqual(new Set(["place:45.465,9.188", "place:45.480,9.210"]));
    expect(place.heat.length && place.heat.every((h: any) => "lat" in h && "lon" in h && "w" in h)).toBeTruthy();
  });

  it("filters by mode and date", async () => {
    const f = await imported();
    const view: any = await mapView(f.c, "country", new Filters({ modes: ["FLYING"] }));
    expect(view.bubbles.find((b: any) => b.key === "country:IT").km_by_mode).toEqual({ FLYING: 2000 });
    const march5: any = await mapView(f.c, "country", new Filters({ dateFrom: "2026-03-05", dateTo: "2026-03-06" }));
    expect(march5.bubbles.filter((b: any) => b.visits).map((b: any) => b.key)).toEqual(["country:NO"]);
  });

  it("totals a lasso selection", async () => {
    const f = await imported();
    const box = [[8, 44], [13, 44], [13, 41], [8, 41], [8, 46]];
    const lasso = [[8, 46], [13, 46], [13, 41], [8, 41], [8, 46]];
    const out: any = await selection(f.c, new Filters({ polygon: lasso }));
    expect([out.visits, out.km_by_mode.IN_PASSENGER_VEHICLE]).toEqual([3, 575]);
    expect(((await selection(f.c, new Filters({ polygon: box }))) as any).visits).toBeLessThan(3);
  });

  it("draws routes only for short ranges, and details arcs", async () => {
    const f = await imported();
    expect((await routes(f.c, new Filters({ dateFrom: "2026-01-01", dateTo: "2026-03-31" }))).limited).toBe(true);
    const short = await routes(f.c, new Filters({ dateFrom: "2026-03-01", dateTo: "2026-03-10" }));
    expect([short.limited, short.lines.length]).toEqual([false, 4]);
    const arc = ((await mapView(f.c, "country", new Filters())) as any).arcs.find((a: any) => "FLYING" in a.modes);
    const d = await arcDetail(f.c, arc.key, new Filters());
    expect([d.count, d.trips[0].mode]).toEqual([1, "FLYING"]);
  });

  it("links spending to the place of the day", async () => {
    const f = await imported();
    await tx(f, "2026-03-02", "Trattoria", -40, "Food");
    await tx(f, "2026-03-01", "Supermercato", -25, "Groceries");
    await tx(f, "2026-03-06", "Kafe", -30, "Food");
    await tx(f, "2026-03-02", "Giroconto", -500, "Transfer");
    await tx(f, "2026-03-20", "No timeline day", -10, "Food");
    const view: any = await mapView(f.c, "city", new Filters());
    const spend = Object.fromEntries(view.spending.map((s: any) => [s.key, s]));
    const roma = Object.keys(spend).find((k) => k.startsWith("city:IT|Lazio"))!;
    expect([spend[roma].amount, spend[roma].top_category, view.totals.spend]).toEqual([40, "Food", 95]);
    const food: any = await mapView(f.c, "country", new Filters({ category: "Food" }));
    expect(food.totals.spend_by_category).toEqual({ Food: 70 });
    expect(food.bubbles.find((b: any) => b.key === "country:IT").visits).toBe(2);
    const detail: any = await groupDetail(f.c, roma, new Filters());
    expect([detail.transactions_by_day[0].date, detail.transactions_by_day[0].transactions[0].description]).toEqual(["2026-03-02", "Trattoria"]);
  });
});

describe("fuel", () => {
  it("matches fuel purchases, not bars at service stations", () => {
    for (const d of ["IPERAL CARBURANTE SOMEWHERE", "Pago con tarjeta en GASOLINERA X", "ENI 01234", "AGIP Stazione", "E.S. REPSOL PUEBLO", "Stazione di servizio Nord"]) {
      expect(isFuelPurchase(d), d).toBe(true);
    }
    for (const d of ["Bep's Castione andeven", "Bar Stazione di servizio", "Trenord", "Genio civile"]) expect(isFuelPurchase(d), d).toBe(false);
  });

  it("reconciles km and fuel, with flags", async () => {
    const f = await imported();
    await tx(f, "2026-03-01", "ENI 0001", -50, "Transport");
    await tx(f, "2026-03-03", "E.S. REPSOL TEST", -20, "Transport");
    await tx(f, "2026-03-04", "ENI 0001", 5, "Transport");
    await tx(f, "2026-03-04", "Bep's Castione", -15, "Transport");
    await tx(f, "2026-03-06", "Esso Oslo rental", -30, "Transport");
    await setFuelPrice(f.c, "2026-03", 2.0);
    const march: any = (await fuelReport(f.c, false)).months.find((m) => m.month === "2026-03");
    expect([march.km, march.km_abroad, march.net_spend, march.fills, march.litres]).toEqual([655, 80, 95, 3, 47.5]);
    expect(march.l_per_100km).toBeCloseTo(7.25, 2);
    expect(march.eur_per_100km).toBeCloseTo(14.5, 2);
    expect([march.checks, march.reliable]).toEqual([[], true]);
    const preview = await previewTripFlag(f.c, "2026-03-05", "2026-03-07");
    expect([preview.km_before, preview.km_after, preview.spend_after]).toEqual([655, 575, 65]);
    await createTripFlag(f.c, "2026-03-05", "2026-03-07", "Noleggio Norvegia");
    const flagged: any = (await fuelReport(f.c, true)).months.find((m) => m.month === "2026-03");
    expect([flagged.km, flagged.km_excluded, flagged.net_spend, flagged.spend_excluded]).toEqual([575, 80, 65, 30]);
    const year: any = (await fuelReport(f.c)).years[0];
    expect([year.year, year.km]).toEqual(["2026", 575]);
  });

  it("labels the months to check", async () => {
    const f = await fresh();
    await load(f, [activity("2026-04-02T08:00:00.000+02:00", "2026-04-02T10:00:00.000+02:00", MILANO, ROMA, "IN_PASSENGER_VEHICLE", 100_000),
      activity("2026-05-02T08:00:00.000+02:00", "2026-05-02T10:00:00.000+02:00", MILANO, ROMA, "IN_PASSENGER_VEHICLE", 300_000)]);
    await tx(f, "2026-04-05", "ENI 1", -40, "Transport");
    await tx(f, "2026-06-01", "ENI 1", -40, "Transport");
    for (const m of ["2026-04", "2026-05", "2026-06"]) await setFuelPrice(f.c, m, 2.0);
    const months = Object.fromEntries((await fuelReport(f.c)).months.map((m) => [m.month, m]));
    expect(months["2026-04"].checks).toEqual(["consumo fuori 4–9 l/100 km"]);
    expect(months["2026-05"].checks).toEqual(["km senza rifornimenti"]);
    expect(months["2026-06"].checks).toEqual(["rifornimenti senza km"]);
    expect("2026-07" in months).toBe(false);
  });

  it("seeds and validates prices", async () => {
    const f = await fresh();
    const prices = await f.c.movements.fuelPrices();
    expect(prices.length).toBeGreaterThan(150);
    expect(prices.every((p) => p.eur_per_litre > 0)).toBe(true);
    expect(await invalid(setFuelPrice(f.c, "2026-13", 1.8))).toBe(true);
    expect(await invalid(setFuelPrice(f.c, "2026-01", 0))).toBe(true);
  });
});

describe("trip flags and homes", () => {
  it("suggests runs abroad with car km, until flagged", async () => {
    const f = await imported();
    const s = await suggestTripFlags(f.c);
    expect(s.length).toBe(1);
    expect([s[0].start_date, s[0].end_date, s[0].country, s[0].km_car]).toEqual(["2026-03-05", "2026-03-06", "NO", 80]);
    await createTripFlag(f.c, "2026-03-04", "2026-03-08", "x");
    expect(await suggestTripFlags(f.c)).toEqual([]);
  });

  it("validates ranges", async () => {
    expect(await invalid(() => validRange("2026-03-08", "2026-03-01"))).toBe(true);
    expect(await invalid(() => validRange("08/03/2026", "2026-03-10"))).toBe(true);
  });

  it("validates and edits homes", async () => {
    const f = await fresh();
    const h = await createHome(f.c, "Casa", ...MILANO, 25, "2020-01-01", null);
    expect((await f.c.movements.homes())[0].label).toBe("Casa");
    expect((await updateHome(f.c, h.id, "Casa nuova", ...MILANO, 30, null, "2024-12-31"))!.end_date).toBe("2024-12-31");
    expect(await invalid(createHome(f.c, "", ...MILANO, 25))).toBe(true);
    expect(await invalid(createHome(f.c, "X", ...MILANO, 0))).toBe(true);
    expect(await invalid(createHome(f.c, "X", ...MILANO, 10, "2025-01-01", "2024-01-01"))).toBe(true);
    expect(await f.c.movements.deleteHome(h.id)).toBe(true);
    expect(await f.c.movements.homes()).toEqual([]);
  });
});

describe("trips", () => {
  it("follows the home active on each day", async () => {
    const f = await imported();
    expect((await trips(f.c, new Filters())).map((t) => t.name)).toEqual(["Norvegia"]);
    await homes(f);
    const found = await trips(f.c, new Filters());
    expect(found.map((t) => [t.start_date, t.end_date, t.name])).toEqual([["2026-03-05", "2026-03-06", "Norvegia"]]);
    expect([found[0].abroad, found[0].days, found[0].km_by_mode]).toEqual([true, 2, { FLYING: 2000, IN_PASSENGER_VEHICLE: 80 }]);
  });

  it("details movements, places and spending", async () => {
    const f = await imported();
    await homes(f);
    await tx(f, "2026-03-05", "Taxi Oslo", -45, "Transport");
    await tx(f, "2026-03-06", "Kafe", -30, "Food");
    await tx(f, "2026-03-07", "Back home", -99, "Food");
    const d = await tripDetail(f.c, "2026-03-05", "2026-03-06");
    expect([d.spend, d.spend_by_category]).toEqual([75, { Transport: 45, Food: 30 }]);
    expect(d.movements.map((m: any) => m.mode)).toEqual(["FLYING", "IN_PASSENGER_VEHICLE"]);
    expect([d.places[0].country, d.bbox.length]).toEqual(["Norvegia", 4]);
    expect(d.transactions_by_day.map((x: any) => x.date)).toEqual(["2026-03-06", "2026-03-05"]);
    expect(await invalid(tripDetail(f.c, "2026-02-01", "2026-02-02"))).toBe(true);
  });

  it("counts only on-the-spot purchases, and flights as travel costs", async () => {
    const f = await imported();
    await homes(f);
    await tx(f, "2026-03-08", "PAGO CON TARJETA EN RESTAURANTES", -60, "Food", "2026-03-06");
    await tx(f, "2026-03-05", "PAGO CON TARJETA EN SUPERMERCADO", -20, "Groceries", "2026-03-03");
    await tx(f, "2026-03-05", "Taxi aeroporto", -35, "Transport");
    await tx(f, "2026-03-06", "Museo", -15, "Entertainment");
    await tx(f, "2026-03-05", "RYANAIR LTD AIRLINE", -120, "Travel");
    await tx(f, "2026-03-06", "WWW.ZALANDO.IT", -80, "Shopping");
    await tx(f, "2026-03-06", "ORDENES PAGO EMITIDAS EN MONEDA", -1000, "Other");
    await tx(f, "2026-03-05", "Affitto", -700, "Housing");
    const trip = (await trips(f.c, new Filters()))[0];
    expect([trip.spend_on_spot, trip.travel_costs[0].kind, trip.spend]).toEqual([110, "volo", 230]);
    expect(trip.spend_by_category).toEqual({ Food: 60, Transport: 35, Entertainment: 15 });
    const detail = await tripDetail(f.c, trip.start_date, trip.end_date);
    expect(new Set(detail.transactions_by_day.flatMap((d: any) => d.transactions.map((t: any) => t.description))))
      .toEqual(new Set(["PAGO CON TARJETA EN RESTAURANTES", "Taxi aeroporto", "Museo"]));
  });

  it("knows what is spending at a place", () => {
    expect(isPlaceSpending("TRANSFERENCIAS // TRANSFERENCIA", "Housing")).toBe(false);
    expect(isPlaceSpending("BONIFICO ESEGUITO", "Other")).toBe(false);
    expect(isPlaceSpending("Luce e gas", "Bills")).toBe(false);
    expect(isPlaceSpending("PAGO CON TARJETA EN RESTAURANTES", "Food")).toBe(true);
    expect(isPlaceSpending("BONIFICO ESEGUITO quota", "Travel")).toBe(true);
  });

  it("matches flights and lodging to the right trip", async () => {
    const f = await imported();
    await homes(f);
    await tx(f, "2026-01-20", "RYANAIR LTD AIRLINE     DUBLIN", -120, "Travel");
    await tx(f, "2026-02-20", "HOTEL ON BOOKING.COM    AMSTERDAM", -300, "Travel");
    await tx(f, "2026-03-06", "Hotel Oslo sentrum", -90, "Travel");
    await tx(f, "2026-03-07", "Easyjet in flight", -9, "Travel");
    await tx(f, "2025-06-01", "RYANAIR LTD AIRLINE", -55, "Travel");
    await tx(f, "2026-02-25", "WWW.ZALANDO.IT", -80, "Shopping");
    await tx(f, "2026-02-26", "AGRITURISMO SAS ristorante", -40, "Food");
    const trip = (await trips(f.c, new Filters()))[0];
    expect(new Set(trip.travel_costs.map((c: any) => `${c.description}|${c.kind}`))).toEqual(new Set([
      "RYANAIR LTD AIRLINE     DUBLIN|volo", "HOTEL ON BOOKING.COM    AMSTERDAM|alloggio", "Hotel Oslo sentrum|alloggio", "Easyjet in flight|volo"]));
    const reasons = Object.fromEntries(trip.travel_costs.map((c: any) => [c.description, c.reason]));
    expect(reasons["RYANAIR LTD AIRLINE     DUBLIN"]).toBe("volo pagato 44 giorni prima della partenza");
    expect(reasons["Hotel Oslo sentrum"]).toBe("pagato durante il viaggio");
    expect(reasons["Easyjet in flight"]).toBe("pagato il giorno del rientro");
    expect([trip.spend_travel, trip.spend]).toEqual([519, trip.spend_on_spot + 519]);
  });

  it("matches a destination named in the description, never a company seat", async () => {
    const f = await imported();
    await homes(f);
    await tx(f, "2025-12-01", "PAGO CON TARJETA EN HOTELES // HOTEL CENTRAL  OSLO  NO", -200, "Travel");
    expect((await trips(f.c, new Filters()))[0].travel_costs[0].reason).toBe("la descrizione cita Oslo");
  });

  it("gives a package paid on a return day to the next trip", async () => {
    const f = await fresh();
    await load(f, [visit("2026-04-01T00:00:00.000+02:00", "2026-04-09T23:00:00.000+02:00", MILANO, "HOME"),
      visit("2026-04-10T00:00:00.000+02:00", "2026-04-11T23:00:00.000+02:00", ROMA),
      visit("2026-04-12T00:00:00.000+02:00", "2026-04-19T23:00:00.000+02:00", MILANO, "HOME"),
      visit("2026-04-20T00:00:00.000+02:00", "2026-04-22T23:00:00.000+02:00", OSLO),
      visit("2026-04-23T00:00:00.000+02:00", "2026-04-30T23:00:00.000+02:00", MILANO, "HOME")]);
    await createHome(f.c, "Milano", ...MILANO, 20, null, null);
    await tx(f, "2026-04-12", "TRANSFERENCIA // cassa comune weroad", -400, "Travel");
    const byStart = Object.fromEntries((await trips(f.c, new Filters())).map((t) => [t.start_date, t]));
    expect(byStart["2026-04-10"].travel_costs).toEqual([]);
    expect(byStart["2026-04-20"].travel_costs[0].kind).toBe("pacchetto");
  });

  it("summarises highlights", async () => {
    const f = await imported();
    await tx(f, "2026-03-06", "Kafe", -30, "Food");
    await tx(f, "2026-03-01", "Supermercato", -25, "Groceries");
    const h: any = await highlights(f.c, new Filters({ dateFrom: "2026-03-01", dateTo: "2026-03-31" }));
    expect([h.home.country, h.countries, h.km]).toEqual(["Italia", 2, Math.round(575 + 1.2 + 2000 + 80)]);
    expect([h.longest_trip.mode, h.longest_trip.km, h.farthest.country, h.days_abroad]).toEqual(["FLYING", 2000, "Norvegia", 2]);
    expect(h.farthest.km).toBeGreaterThan(1500);
    expect([h.trips, h.spend_travel, h.spend_travel_top[0].name]).toEqual([1, 30, "Norvegia"]);
    expect([h.new_countries.map((c: any) => c.code), h.modes[0].mode]).toEqual([["NO"], "FLYING"]);
    expect(JSON.stringify(h).includes('"lat"')).toBe(false);
  });
});

describe("API and privacy", () => {
  it("imports, maps, details and edits through the API", async () => {
    const f = await fresh();
    const form = (text: string) => {
      const d = new FormData();
      d.append("file", new File([text], "timeline.json"));
      return d;
    };
    const res = await f.w.request("POST", "/api/movements/import", { form: form(timeline(BASE)) });
    expect([res.status, (await res.json() as any).imported]).toEqual([200, 8]);
    expect((await f.w.request("POST", "/api/movements/import", { form: form('{"nope": 1}') })).status).toBe(400);
    const status = await f.w.json("GET", "/api/movements/status");
    expect([status.visits, status.first]).toEqual([4, "2026-02-28"]);
    const world = await f.w.json("GET", "/api/movements/map?zoom=1");
    expect([world.level, world.bubbles.length]).toEqual(["country", 2]);
    const city = await f.w.json("GET", "/api/movements/map?zoom=11&bbox=9,45,9.5,46");
    expect([city.level, city.places.length]).toEqual(["place", 2]);
    expect((await f.w.request("GET", "/api/movements/map?zoom=7&bbox=1,2,3")).status).toBe(400);
    const detail = await f.w.json("GET", "/api/movements/detail?key=country:IT");
    expect([detail.found, detail.visits]).toEqual([true, 3]);
    expect((await f.w.request("GET", "/api/movements/detail?key=bogus:1")).status).toBe(400);
    const label = await f.w.json("PUT", "/api/movements/places", { lat: MILANO[0], lon: MILANO[1], label: "Casa" });
    expect((await f.w.json("GET", "/api/movements/map?zoom=11&bbox=9,45,9.5,46")).places.some((p: any) => p.label === "Casa")).toBe(true);
    expect((await f.w.request("DELETE", `/api/movements/places/${label.id}`)).status).toBe(200);
    const flag = await f.w.request("POST", "/api/movements/trip-flags", { json: { start_date: "2026-03-05", end_date: "2026-03-06", note: "Noleggio" } });
    expect(flag.status).toBe(201);
    const fid = (await flag.json() as any).id;
    expect((await f.w.request("PUT", `/api/movements/trip-flags/${fid}`, { json: { start_date: "2026-03-05", end_date: "2026-03-07", note: "N" } })).status).toBe(200);
    expect((await f.w.request("POST", "/api/movements/trip-flags", { json: { start_date: "2026-03-09", end_date: "2026-03-01" } })).status).toBe(400);
    expect((await f.w.request("DELETE", `/api/movements/trip-flags/${fid}`)).status).toBe(200);
    expect((await f.w.request("DELETE", `/api/movements/trip-flags/${fid}`)).status).toBe(404);
    const sel = await f.w.request("POST", "/api/movements/selection", { json: { polygon: [[8, 46], [13, 46], [13, 41], [8, 41], [8, 46]] } });
    expect([sel.status, (await sel.json() as any).visits]).toEqual([200, 3]);
    expect((await f.w.request("PUT", "/api/movements/fuel/prices/2026-03", { json: { eur_per_litre: 0 } })).status).toBe(422);
    expect((await f.w.request("GET", "/api/movements/fuel")).status).toBe(200);
    expect((await f.w.json("GET", "/api/movements/geo/countries")).features.length).toBeGreaterThan(0);
  });

  it("finds trips, homes and cities through the API", async () => {
    const f = await fresh();
    await load(f);
    expect((await f.w.request("POST", "/api/movements/homes", { json: { label: "Milano", lat: MILANO[0], lon: MILANO[1], radius_km: 20 } })).status).toBe(201);
    expect((await f.w.request("POST", "/api/movements/homes", { json: { label: "X", lat: 1, lon: 1, radius_km: 0 } })).status).toBe(422);
    const found = await f.w.json("GET", "/api/movements/trips");
    expect(found[0].name).toBe("Norvegia");
    expect((await f.w.json("GET", `/api/movements/trips/${found[0].start_date}/${found[0].end_date}`)).movements.length).toBeGreaterThan(0);
    expect((await f.w.request("GET", "/api/movements/trips/2026-02-01/2026-02-02")).status).toBe(400);
    const hits = await f.w.json("GET", "/api/movements/geo/cities?q=Sondrio");
    expect([hits[0].name, hits[0].country]).toEqual(["Sondrio", "Italia"]);
  });

  it("never echoes coordinates in errors", async () => {
    const f = await fresh();
    const res = await f.w.request("GET", "/api/movements/map?zoom=7&bbox=45.4650,9.1880,abc,1");
    expect(res.status).toBe(400);
    expect((await res.text()).includes("45.465")).toBe(false);
  });

  it("assistant tools return no coordinates, and SQL can't read movements", async () => {
    const f = await imported();
    const data: any = await getMovementSummary(f.c, { level: "city" });
    const out = JSON.stringify(data);
    expect(data.groups.length > 0 && !out.includes('"lat"') && !out.includes("45.46")).toBe(true);
    expect(out.includes("IN_PASSENGER_VEHICLE")).toBe(true);
    expect((await getFuelReport(f.c, {})).months.length).toBeGreaterThan(0);
    expect("suggestions" in await getTripFlagSuggestions(f.c, {})).toBe(true);
    expect(((await runSql(f.c, { query: "SELECT lat, lon FROM movement_visits" })) as any).error).toBeTruthy();
    const names = (await getSchema(f.c, {})).tables.map((t) => t.name);
    expect(names.includes("movement_visits")).toBe(false);
    expect(names.includes("trip_flags")).toBe(true);
  });

  it("chat and MCP expose the same tools, movements included", () => {
    const chat = new Set<string>(TOOL_SCHEMAS.map((t) => t.function.name));
    for (const n of ["get_movement_summary", "get_fuel_report", "get_trip_flag_suggestions"]) expect(chat.has(n)).toBe(true);
    expect(new Set(MCP_TOOLS.map((t) => t.name))).toEqual(chat);
    expect(new Set(Object.keys(HANDLERS))).toEqual(chat);
  });
});
