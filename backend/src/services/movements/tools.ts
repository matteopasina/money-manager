/** Movement tools for the chat: JSON-ready summaries without coordinates
 * (their output goes to a third-party LLM provider). Port of movements/tools.py. */
import type { Container } from "../../context";
import { pyInt, truthy } from "../../py";
import { Filters } from "./core";
import { suggestTripFlags } from "./flags";
import { fuelReport } from "./fuel";
import { mapView } from "./map";
import { highlights, TRIP_CATEGORIES, trips } from "./travel";

type In = Record<string, any>;
const get = (inputs: In | null, k: string, d: unknown = null) => (inputs && k in inputs ? inputs[k] : d);

export async function getTrips(c: Container, inputs: In) {
  const found = await trips(c, new Filters({ dateFrom: get(inputs, "date_from"), dateTo: get(inputs, "date_to") }));
  return {
    trips: found.slice(0, pyInt(get(inputs, "limit", 20))),
    note: `spend = spese sul posto (${TRIP_CATEGORIES.join(", ")}) + voli/alloggi/noleggi abbinati al viaggio `
      + "(travel_costs, ciascuno con il motivo dell'abbinamento); acquisti generici esclusi.",
  };
}

export const getMovementHighlights = (c: Container, inputs: In) =>
  highlights(c, new Filters({ dateFrom: get(inputs, "date_from"), dateTo: get(inputs, "date_to") }));

const COORD_KEYS = new Set(["lat", "lon", "from", "to", "coords"]);

function stripCoords(obj: unknown): unknown {
  if (Array.isArray(obj)) return obj.map(stripCoords);
  if (obj && typeof obj === "object") {
    return Object.fromEntries(Object.entries(obj).filter(([k, v]) => !COORD_KEYS.has(k)
      && !(k === "key" && (String(v).startsWith("place:") || String(v).startsWith("cell:")))).map(([k, v]) => [k, stripCoords(v)]));
  }
  return obj;
}

export async function getMovementSummary(c: Container, inputs: In) {
  const level = get(inputs, "level") || "country";
  if (!["country", "region", "city"].includes(level)) return { error: "level deve essere country, region o city" };
  const modes = (get(inputs, "modes") || []) as string[];
  const f = new Filters({ dateFrom: get(inputs, "date_from"), dateTo: get(inputs, "date_to"), modes: modes.map((m) => String(m).toUpperCase()),
    category: get(inputs, "category") });
  const view = await mapView(c, level, f);
  const limit = pyInt(get(inputs, "limit", 20));
  return stripCoords({
    level, totals: view.totals, groups: (view.bubbles as unknown[]).slice(0, limit), long_trips: (view.arcs as unknown[]).slice(0, limit),
    note: "Spese collegate ai luoghi per giorno (luogo con più tempo trascorso), non per negozio.",
  });
}

export async function getFuelReport(c: Container, inputs: In) {
  const year = get(inputs, "year");
  return fuelReport(c, truthy(get(inputs, "exclude_flags", true)), truthy(year) ? pyInt(year) : null);
}

export async function getTripFlagSuggestions(c: Container, _inputs: In) {
  return { suggestions: await suggestTripFlags(c), existing: await c.movements.tripFlags() };
}
