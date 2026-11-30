/** Spostamenti caches: a cold isolate reuses the trips stored in D1, and any
 * change to the data they come from recomputes them. */
import { describe, expect, it } from "vitest";
import { forgetTripsInMemory } from "../src/services/movements/travel";
import { demoWorld } from "./demo";

describe("trips cache", () => {
  it("is reused by a cold isolate and recomputed when the data changes", async () => {
    const w = await demoWorld();
    const first = await w.json("GET", "/api/movements/trips");
    expect(first.length).toBeGreaterThan(0);
    const stored = JSON.parse((await w.sql<{ value: string }>("SELECT value FROM app_settings WHERE key = '_trips_cache'"))[0].value);
    // Mark the stored copy: a cold isolate must serve it without recomputing.
    stored.trips[0].name = "from the stored copy";
    await w.sql("UPDATE app_settings SET value = ? WHERE key = '_trips_cache'", JSON.stringify(stored));
    forgetTripsInMemory();
    const cold = await w.json("GET", "/api/movements/trips");
    expect(cold.some((t: any) => t.name === "from the stored copy")).toBe(true);
    // New spending changes the fingerprint: the trips are computed again.
    await w.sql("INSERT INTO transactions (account_id, date, description, amount, amount_base, category) VALUES (1, '2026-11-14', 'CAFFE DEMO', -2, -2, 'Food')");
    forgetTripsInMemory();
    const fresh = await w.json("GET", "/api/movements/trips");
    expect(fresh.some((t: any) => t.name === "from the stored copy")).toBe(false);
  });

  it("keeps home countries and trips out of the settings API", async () => {
    const w = await demoWorld();
    await w.json("GET", "/api/movements/highlights");
    const settings = await w.json("GET", "/api/settings");
    expect(Object.keys(settings).some((k) => k.startsWith("_"))).toBe(false);
  });
});
