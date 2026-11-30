/** Spostamenti: movement history on a globe. Every GET returns aggregates.
 * Coordinates are never logged or echoed in errors; areas are POSTed. */
import { Hono } from "hono";
import { body } from "../body";
import type { AppEnv } from "../context";
import { HttpError } from "../errors";
import { pathInt, query } from "../params";
import { Filters, LEVELS, levelForZoom, parseBbox } from "../services/movements/core";
import { createTripFlag, suggestTripFlags, updateTripFlag } from "../services/movements/flags";
import { fuelReport, previewTripFlag, setFuelPrice } from "../services/movements/fuel";
import { createHome, updateHome } from "../services/movements/homes";
import { importTimeline } from "../services/movements/importer";
import { arcDetail, geoOf, groupDetail, listPlaceLabels, mapView, routes as routeLines, selection, setPlaceLabel, status } from "../services/movements/map";
import { highlights, tripDetail, trips } from "../services/movements/travel";
import { ValidationError } from "../validation";

function filters(from: string | null, to: string | null, modes: string | null, category: string | null, bbox: string | null = null) {
  return new Filters({ dateFrom: from || null, dateTo: to || null, category: category || null, bbox: parseBbox(bbox),
    modes: (modes || "").split(",").map((m) => m.trim().toUpperCase()).filter(Boolean) });
}

const TRIP_FLAG = { start_date: { kind: "str" }, end_date: { kind: "str" }, note: { kind: "str", default: "" } } as const;
const HOME = {
  label: { kind: "str" }, lat: { kind: "float" }, lon: { kind: "float" }, radius_km: { kind: "float", default: 30, gt: 0, le: 300 },
  start_date: { kind: "str", default: null, nullable: true }, end_date: { kind: "str", default: null, nullable: true },
} as const;
type HomeIn = { label: string; lat: number; lon: number; radius_km: number; start_date: string | null; end_date: string | null };

/** The uploaded file as text chunks (invalid UTF-8 replaced, like errors="replace"). */
async function* uploadChunks(file: File): AsyncGenerator<string> {
  const reader = file.stream().pipeThrough(new TextDecoderStream()).getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    yield value;
  }
}

export const movementRoutes = new Hono<AppEnv>()
  .get("/status", async (ctx) => ctx.json(await status(ctx.var.c)))
  .get("/highlights", async (ctx) => {
    const q = query(ctx);
    return ctx.json(await highlights(ctx.var.c, filters(q.str("from"), q.str("to"), null, null)));
  })
  .get("/trips", async (ctx) => {
    const q = query(ctx);
    return ctx.json(await trips(ctx.var.c, filters(q.str("from"), q.str("to"), null, null)));
  })
  .get("/trips/:start/:end", async (ctx) => ctx.json(await tripDetail(ctx.var.c, ctx.req.param("start"), ctx.req.param("end"))))
  .get("/geo/cities", async (ctx) => ctx.json((await (await geoOf(ctx.var.c)).full()).searchCities(query(ctx).requiredStr("q", 2, 60))))
  .get("/geo/countries", async (ctx) => ctx.json((await (await geoOf(ctx.var.c)).full()).countries))
  .get("/map", async (ctx) => {
    const q = query(ctx);
    const zoom = q.float("zoom", 1.5, { ge: 0, le: 24 });
    const level = q.str("level") || levelForZoom(zoom);
    if (!LEVELS.includes(level)) throw new HttpError(400, "Livello non valido");
    const f = filters(q.str("from"), q.str("to"), q.str("modes"), q.str("category"), level !== "country" ? q.str("bbox") : null);
    const layers = (q.str("layers") ?? "places,spending").split(",").filter(Boolean);
    return ctx.json(await mapView(ctx.var.c, level, f, layers));
  })
  .get("/detail", async (ctx) => {
    const q = query(ctx);
    return ctx.json(await groupDetail(ctx.var.c, q.requiredStr("key"), filters(q.str("from"), q.str("to"), q.str("modes"), q.str("category"))));
  })
  .get("/arc", async (ctx) => {
    const q = query(ctx);
    return ctx.json(await arcDetail(ctx.var.c, q.requiredStr("key"), filters(q.str("from"), q.str("to"), q.str("modes"), q.str("category"))));
  })
  .get("/routes", async (ctx) => {
    const q = query(ctx);
    const from = q.requiredStr("from");
    const to = q.requiredStr("to");
    return ctx.json(await routeLines(ctx.var.c, filters(from, to, q.str("modes"), q.str("category"))));
  })
  .post("/selection", async (ctx) => {
    const { value } = await body<{ polygon: number[][]; date_from: string | null; date_to: string | null; modes: string[]; category: string | null }>(
      ctx.req.raw, {
        polygon: { kind: "list", minLength: 4, maxLength: 2000, items: { kind: "list", items: { kind: "float" } }, check: (v: number[][]) => {
          if (v.some((p) => p.length !== 2)) throw new Error("Ogni punto deve avere [lon, lat]");
          return v;
        } },
        date_from: { kind: "str", default: null, nullable: true }, date_to: { kind: "str", default: null, nullable: true },
        modes: { kind: "list", default: [], items: { kind: "str" } }, category: { kind: "str", default: null, nullable: true },
      });
    const f = new Filters({ dateFrom: value.date_from, dateTo: value.date_to, modes: value.modes.map((m) => m.toUpperCase()),
      category: value.category, polygon: value.polygon });
    return ctx.json(await selection(ctx.var.c, f));
  })
  .post("/import", async (ctx) => {
    let file: unknown = null;
    try {
      file = (await ctx.req.raw.formData()).get("file");
    } catch {
      file = null;
    }
    if (!(file instanceof File)) throw new ValidationError([{ type: "missing", loc: ["body", "file"], msg: "Field required", input: null }]);
    return ctx.json(await importTimeline(ctx.var.c, uploadChunks(file)));
  })
  .get("/places", async (ctx) => ctx.json(await listPlaceLabels(ctx.var.c)))
  .put("/places", async (ctx) => {
    const { value } = await body<{ lat: number; lon: number; label: string }>(ctx.req.raw,
      { lat: { kind: "float" }, lon: { kind: "float" }, label: { kind: "str" } });
    return ctx.json(await setPlaceLabel(ctx.var.c, value.lat, value.lon, value.label));
  })
  .delete("/places/:place_id", async (ctx) => {
    if (!(await ctx.var.c.movements.deletePlaceLabel(pathInt(ctx, "place_id")))) throw new HttpError(404, "Etichetta non trovata");
    return ctx.json({ ok: true });
  })
  .get("/trip-flags", async (ctx) => ctx.json(await ctx.var.c.movements.tripFlags()))
  .get("/trip-flags/suggestions", async (ctx) => ctx.json(await suggestTripFlags(ctx.var.c)))
  .post("/trip-flags/preview", async (ctx) => {
    const { value } = await body<{ start_date: string; end_date: string }>(ctx.req.raw, TRIP_FLAG);
    return ctx.json(await previewTripFlag(ctx.var.c, value.start_date, value.end_date));
  })
  .post("/trip-flags", async (ctx) => {
    const { value } = await body<{ start_date: string; end_date: string; note: string }>(ctx.req.raw, TRIP_FLAG);
    return ctx.json(await createTripFlag(ctx.var.c, value.start_date, value.end_date, value.note), 201);
  })
  .put("/trip-flags/:flag_id", async (ctx) => {
    const id = pathInt(ctx, "flag_id");
    const { value } = await body<{ start_date: string; end_date: string; note: string }>(ctx.req.raw, TRIP_FLAG);
    const out = await updateTripFlag(ctx.var.c, id, value.start_date, value.end_date, value.note);
    if (!out) throw new HttpError(404, "Intervallo non trovato");
    return ctx.json(out);
  })
  .delete("/trip-flags/:flag_id", async (ctx) => {
    if (!(await ctx.var.c.movements.deleteTripFlag(pathInt(ctx, "flag_id")))) throw new HttpError(404, "Intervallo non trovato");
    return ctx.json({ ok: true });
  })
  .get("/homes", async (ctx) => ctx.json(await ctx.var.c.movements.homes()))
  .post("/homes", async (ctx) => {
    const { value: h } = await body<HomeIn>(ctx.req.raw, HOME);
    return ctx.json(await createHome(ctx.var.c, h.label, h.lat, h.lon, h.radius_km, h.start_date, h.end_date), 201);
  })
  .put("/homes/:home_id", async (ctx) => {
    const id = pathInt(ctx, "home_id");
    const { value: h } = await body<HomeIn>(ctx.req.raw, HOME);
    const out = await updateHome(ctx.var.c, id, h.label, h.lat, h.lon, h.radius_km, h.start_date, h.end_date);
    if (!out) throw new HttpError(404, "Casa non trovata");
    return ctx.json(out);
  })
  .delete("/homes/:home_id", async (ctx) => {
    if (!(await ctx.var.c.movements.deleteHome(pathInt(ctx, "home_id")))) throw new HttpError(404, "Casa non trovata");
    return ctx.json({ ok: true });
  })
  .get("/fuel", async (ctx) => {
    const q = query(ctx);
    return ctx.json(await fuelReport(ctx.var.c, q.bool("exclude_flags", true), q.int("year", null)));
  })
  .get("/fuel/prices", async (ctx) => ctx.json(await ctx.var.c.movements.fuelPrices()))
  .put("/fuel/prices/:month", async (ctx) => {
    const { value } = await body<{ eur_per_litre: number }>(ctx.req.raw, { eur_per_litre: { kind: "float", gt: 0, le: 10 } });
    return ctx.json(await setFuelPrice(ctx.var.c, ctx.req.param("month"), value.eur_per_litre));
  });
