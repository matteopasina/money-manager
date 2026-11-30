/** test_golden_api_write: every mutating endpoint, each followed by the GETs
 * that show its effect. Invented data only; time frozen at 2026-11-15. */
import { describe, expect, it } from "vitest";
import { decryptCheck } from "./privacy";
import { demoWorld, emptyWorld, Flow } from "./demo";
import { expectSteps as expectSnapshot, snapshot } from "./snapshots";

const ll = (p: [number, number]) => `${p[0]}°, ${p[1]}°`;
const KEY = "semantic" + "Segments";

function syntheticTimeline(): string {
  const milano: [number, number] = [45.46, 9.19];
  const bergamo: [number, number] = [45.70, 9.67];
  const segments = [
    { startTime: "2026-11-10T08:00:00.000+01:00", endTime: "2026-11-10T09:00:00.000+01:00",
      activity: { start: { latLng: ll(milano) }, end: { latLng: ll(bergamo) }, distanceMeters: 52000, topCandidate: { type: "IN_PASSENGER_VEHICLE" } } },
    { startTime: "2026-11-10T09:30:00.000+01:00", endTime: "2026-11-10T18:00:00.000+01:00",
      visit: { hierarchyLevel: 0, topCandidate: { semanticType: "WORK", placeLocation: { latLng: ll(bergamo) } } } },
    { startTime: "2026-11-10T10:00:00.000+01:00", endTime: "2026-11-10T11:00:00.000+01:00",
      visit: { hierarchyLevel: 1, topCandidate: { placeLocation: { latLng: ll(bergamo) } } } },
    { startTime: "2026-11-10T19:00:00.000+01:00", endTime: "2026-11-10T19:10:00.000+01:00",
      activity: { start: { latLng: ll(bergamo) }, end: { latLng: ll(milano) }, distanceMeters: 9_000_000, topCandidate: { type: "IN_PASSENGER_VEHICLE" } } },
    { startTime: "2026-11-11T08:00:00.000+01:00", endTime: "2026-11-11T09:00:00.000+01:00", activity: { start: {}, end: {} } },
    { startTime: "bad" },
    { startTime: "2026-11-11T08:00:00.000+01:00", endTime: "2026-11-11T09:00:00.000+01:00" },
  ];
  return pyDumpsLike({ [KEY]: segments });
}

/** json.dumps layout (", " / ": "), as the Python test uploads it. */
const pyDumpsLike = (v: unknown) => JSON.stringify(v).replace(/,"/g, ', "').replace(/":/g, '": ');

describe("api_write", () => {
  it("accounts_and_fx", async () => {
    const f = new Flow(await demoWorld());
    await f.call("POST", "/api/accounts", { name: "Nuovo Demo", currency: "chf", account_type: "liquid" });
    await f.call("POST", "/api/accounts", { name: "Nuovo Demo" });
    await f.call("POST", "/api/accounts", { name: "   " });
    await f.call("POST", "/api/accounts", { name: "Altro Demo", currency: " " });
    await f.call("POST", "/api/accounts", {});
    await f.call("PATCH", "/api/accounts/7", { name: "Rinominato Demo", active: false });
    await f.call("PATCH", "/api/accounts/7", { currency: "eur", account_type: null });
    await f.call("PATCH", "/api/accounts/999", { name: "X" });
    await f.call("GET", "/api/accounts");
    await f.call("GET", "/api/accounts?active_only=true");
    await f.call("PUT", "/api/accounts/fx-rates/chf", { rate: 1.07 });
    await f.call("PUT", "/api/accounts/fx-rates/USD", { rate: 0.95 });
    await f.call("PUT", "/api/accounts/fx-rates/GBP", { rate: 0 });
    await f.call("PUT", "/api/accounts/fx-rates/GBP", { rate: -1 });
    await f.call("GET", "/api/accounts/fx-rates");
    expectSnapshot("api_write", "accounts_and_fx", f.steps);
  });

  it("balances", async () => {
    const f = new Flow(await demoWorld());
    await f.call("POST", "/api/balances", { account_id: 1, date: "2026-11-15", amount_native: 5000.5, amount_base: 5000.5 });
    await f.call("POST", "/api/balances", { account_id: 1, date: "2026-11-15", amount_native: 5100, amount_base: 5100 });
    await f.call("POST", "/api/balances/batch", [
      { account_id: 2, date: "2026-11-01", amount_native: 1, amount_base: 1 },
      { account_id: 5, date: "2026-11-01", amount_native: 100, amount_base: 92 }]);
    await f.call("POST", "/api/balances/batch", []);
    await f.call("POST", "/api/balances", { account_id: 1, date: "2026-11-15" });
    await f.call("PUT", "/api/balances/1", { amount_native: 1.5, amount_base: 1.25 });
    await f.call("PUT", "/api/balances/99999", { amount_native: 1, amount_base: 1 });
    await f.call("DELETE", "/api/balances/2");
    await f.call("DELETE", "/api/balances/99999");
    await f.call("GET", "/api/balances");
    expectSnapshot("api_write", "balances", f.steps);
  });

  it("transaction_category", async () => {
    const f = new Flow(await demoWorld());
    await f.call("PATCH", "/api/transactions/1/category", { category: "Food" });
    await f.call("PATCH", "/api/transactions/2/category", { category: "" });
    await f.call("PATCH", "/api/transactions/3/category", { category: null });
    await f.call("PATCH", "/api/transactions/4/category", {});
    await f.call("PATCH", "/api/transactions/99999/category", { category: "Food" });
    await f.call("GET", "/api/transactions?start=2025-11-01&end=2025-11-30");
    expectSnapshot("api_write", "transaction_category", f.steps);
  });

  it("categories_and_rules", async () => {
    const f = new Flow(await demoWorld());
    await f.call("POST", "/api/categories", { name: "  Animali  ", color: "#123456" });
    await f.call("POST", "/api/categories", { name: "Animali" });
    await f.call("POST", "/api/categories", { name: " " });
    await f.call("PUT", "/api/categories/1", { name: "Spesa", color: "#000000", is_income: false, is_transfer: false });
    await f.call("PUT", "/api/categories/1", { name: "Food" });
    await f.call("PUT", "/api/categories/999", { name: "Nessuna" });
    await f.call("POST", "/api/categories/rules", { keyword: " Trattoria ", category_name: "Food", match_field: "description", priority: 5 });
    await f.call("POST", "/api/categories/rules", { keyword: "metro", category_name: "Transport" });
    await f.call("POST", "/api/categories/rules", { keyword: "x", category_name: "Missing" });
    await f.call("POST", "/api/categories/rules", { keyword: "x", category_name: "Food", match_field: "both" });
    await f.call("PUT", "/api/categories/rules/1", { keyword: "SUPERMERCATO", category_name: "Spesa", priority: 20 });
    await f.call("PUT", "/api/categories/rules/1", { keyword: "x", category_name: "Missing" });
    await f.call("GET", "/api/categories/rules");
    await f.call("POST", "/api/categories/rules/reapply");
    await f.call("POST", "/api/categories/rules/seed-defaults");
    await f.call("POST", "/api/categories/rules/seed-defaults");
    await f.call("DELETE", "/api/categories/rules/2");
    await f.call("GET", "/api/categories/rules");
    await f.call("POST", "/api/categories/reset-colors");
    await f.call("DELETE", "/api/categories/19");
    await f.call("DELETE", "/api/categories/999");
    await f.call("GET", "/api/categories");
    await f.call("GET", "/api/budgets");
    await f.call("GET", "/api/transactions?start=2026-11-01");
    expectSnapshot("api_write", "categories_and_rules", f.steps);
  });

  it("settings_secrets", async () => {
    const w = await demoWorld();
    const f = new Flow(w);
    await f.call("GET", "/api/settings");
    await f.call("PUT", "/api/settings/llm_api_key", { value: "test-not-a-real-key" });
    await f.call("PUT", "/api/settings/binance_api_secret", { value: "__secret__" });
    await f.call("PUT", "/api/settings/ib_token", { value: "" });
    await f.call("PUT", "/api/settings/llm_model", { value: "demo/model" });
    await f.call("PUT", "/api/settings/llm_model", {});
    await f.call("GET", "/api/settings");
    await f.call("PUT", "/api/settings/llm_api_key", { value: "__secret__" });
    await f.call("GET", "/api/settings");
    const stored = Object.fromEntries((await w.sql<{ key: string; value: string }>("SELECT key, value FROM app_settings")).map((r) => [r.key, r.value]));
    expect(stored.llm_api_key.startsWith("enc:") && !stored.llm_api_key.includes("test-not-a-real-key")).toBe(true);
    expect("binance_api_secret" in stored).toBe(false);
    await decryptCheck(w, "llm_api_key", "test-not-a-real-key");
    expectSnapshot("api_write", "settings_secrets", f.steps);
  });

  it("sync_unconfigured", async () => {
    const f = new Flow(await demoWorld());
    await f.call("GET", "/api/sync/status");
    await f.call("PUT", "/api/sync/settings", { enabled: true, interval_hours: 6 });
    await f.call("PUT", "/api/sync/settings", { enabled: true, interval_hours: 0.5 });
    await f.call("GET", "/api/sync/status");
    await f.call("POST", "/api/sync/run-now");
    expectSnapshot("api_write", "sync_unconfigured", f.steps);
  });

  it("budgets", async () => {
    const f = new Flow(await demoWorld());
    await f.call("POST", "/api/budgets", { category_name: "Health", monthly_amount: 40 });
    await f.call("POST", "/api/budgets", { category_name: "Health", monthly_amount: 50 });
    await f.call("POST", "/api/budgets", { category_name: "Income", monthly_amount: 50 });
    await f.call("POST", "/api/budgets", { category_name: "Transfer", monthly_amount: 50 });
    await f.call("POST", "/api/budgets", { category_name: "Nope", monthly_amount: 50 });
    await f.call("POST", "/api/budgets", { category_name: "Bills", monthly_amount: 0 });
    await f.call("POST", "/api/budgets", { category_name: "__total__", monthly_amount: 2500, rollover: true });
    await f.call("PUT", "/api/budgets/1", { category_name: "Groceries", monthly_amount: 300, rollover: true, active: true });
    await f.call("PUT", "/api/budgets/1", { category_name: "Food", monthly_amount: 300 });
    await f.call("PUT", "/api/budgets/1", { category_name: "Bills", monthly_amount: 300 });
    await f.call("PUT", "/api/budgets/1", { category_name: "Income", monthly_amount: 300 });
    await f.call("PUT", "/api/budgets/999", { category_name: "Bills", monthly_amount: 300 });
    await f.call("PUT", "/api/budgets/2", { category_name: "Food", monthly_amount: 220, active: false });
    await f.call("GET", "/api/budgets");
    await f.call("GET", "/api/budgets/history?months=3");
    await f.call("DELETE", "/api/budgets/3");
    await f.call("DELETE", "/api/budgets/999");
    await f.call("GET", "/api/budgets");
    await f.call("GET", "/api/assistant/budget-risks");
    expectSnapshot("api_write", "budgets", f.steps);
  });

  it("stock_positions", async () => {
    const w = await demoWorld();
    const f = new Flow(w);
    await f.call("PUT", "/api/stock-positions/999", { quantity: 1 });
    await f.call("PUT", "/api/stock-positions/1", { quantity: 1 });
    await f.call("PUT", "/api/stock-positions/4", { quantity: -1 });
    await f.call("PUT", "/api/stock-positions/4", { quantity: 12.5 });
    await f.call("GET", "/api/stock-positions");
    w.web.add("GET", "https://query1.finance.yahoo.com/v8/finance/chart/MSFT", { json: { chart: { result: [{ meta: {
      symbol: "MSFT", currency: "USD", regularMarketPrice: 400.0, regularMarketTime: 1794690000 } }] } } });
    w.web.add("GET", "https://api.frankfurter.dev/v1/latest", { json: { base: "USD", date: "2026-11-14", rates: { EUR: 0.86 } } });
    await f.call("POST", "/api/stock-positions/sync");
    await f.call("GET", "/api/stock-positions");
    await f.call("GET", "/api/balances");
    w.web.reset().add("GET", "https://query1.finance.yahoo.com/v8/finance/chart/MSFT", { status: 500 });
    await f.call("POST", "/api/stock-positions/sync");
    await f.call("GET", "/api/sync/status");
    expectSnapshot("api_write", "stock_positions", { steps: f.steps, calls: w.web.calls });
  });

  it("usage_events", async () => {
    const f = new Flow(await demoWorld());
    const events = [
      { kind: "page_view", page: "/budgets?x=1", ref: "/dashboard", session: "abcdef12" },
      { kind: "action", page: "/budgets", target: "budgets.create", session: "abcdef12" },
      { kind: "action", page: "/budgets", target: "amount-12345" },
      { kind: "page_leave", page: "/transactions/42", duration_ms: 5000 },
      { kind: "form_abandon", page: "/budgets", target: "budget", duration_ms: 1200 },
      { kind: "error", page: "/movements", target: "map-load", source: "map", status: 503 },
      { kind: "env", page: "/dashboard", vw: 1287, vh: 803, theme: "fuoco/dark" },
      { kind: "bogus", page: "/dashboard" },
      "not-an-event",
    ];
    await f.call("POST", "/api/usage/events", { events });
    await f.call("POST", "/api/usage/events", { events: Array(101).fill({}) });
    await f.call("GET", "/api/usage/summary?days=30");
    await f.call("GET", "/api/usage/summary.md?days=30");
    await f.call("DELETE", "/api/usage/events");
    await f.call("PUT", "/api/settings/usage_tracking_enabled", { value: "false" });
    await f.call("POST", "/api/usage/events", { events: events.slice(0, 1) });
    await f.call("GET", "/api/usage/summary");
    expectSnapshot("api_write", "usage_events", f.steps);
  });

  it("movement_writes", async () => {
    const f = new Flow(await demoWorld());
    const payload = syntheticTimeline();
    await f.upload("/api/movements/import", "export.json", payload);
    await f.upload("/api/movements/import", "export.json", payload);
    await f.upload("/api/movements/import", "export.json", '{"other": []}');
    await f.call("GET", "/api/movements/status");
    await f.call("PUT", "/api/movements/places", { lat: 45.4601, lon: 9.1899, label: " Casa " });
    await f.call("PUT", "/api/movements/places", { lat: 45.46, lon: 9.19, label: "Casa Demo" });
    await f.call("PUT", "/api/movements/places", { lat: 45.46, lon: 9.19, label: "" });
    await f.call("PUT", "/api/movements/places", { lat: 95, lon: 9.19, label: "X" });
    await f.call("PUT", "/api/movements/places", { lat: 45, lon: 9, label: "x".repeat(61) });
    await f.call("GET", "/api/movements/places");
    await f.call("GET", "/api/movements/map?zoom=12");
    await f.call("GET", "/api/movements/detail?key=place:45.460,9.190");
    await f.call("DELETE", "/api/movements/places/1");
    await f.call("DELETE", "/api/movements/places/1");
    await f.call("POST", "/api/movements/trip-flags/preview", { start_date: "2026-11-10", end_date: "2026-11-10" });
    await f.call("POST", "/api/movements/trip-flags/preview", { start_date: "2026-11-10", end_date: "2026-11-01" });
    await f.call("POST", "/api/movements/trip-flags", { start_date: "2026-11-10", end_date: "2026-11-10", note: " Noleggio " });
    await f.call("POST", "/api/movements/trip-flags", { start_date: "bad", end_date: "2026-11-10" });
    await f.call("PUT", "/api/movements/trip-flags/1", { start_date: "2026-11-09", end_date: "2026-11-10", note: "Taxi" });
    await f.call("PUT", "/api/movements/trip-flags/999", { start_date: "2026-11-09", end_date: "2026-11-10" });
    await f.call("PUT", "/api/movements/trip-flags/1", { start_date: "2026-11-11", end_date: "2026-11-10" });
    await f.call("GET", "/api/movements/trip-flags");
    await f.call("GET", "/api/movements/fuel");
    await f.call("DELETE", "/api/movements/trip-flags/1");
    await f.call("DELETE", "/api/movements/trip-flags/1");
    await f.call("POST", "/api/movements/homes", { label: "Casa Demo", lat: 45.46, lon: 9.19, radius_km: 25, start_date: "2026-01-01" });
    await f.call("POST", "/api/movements/homes", { label: "Seconda Demo", lat: 41.9, lon: 12.5, start_date: "2026-09-01", end_date: "2026-08-01" });
    await f.call("POST", "/api/movements/homes", { label: "", lat: 41.9, lon: 12.5 });
    await f.call("POST", "/api/movements/homes", { label: "X", lat: 41.9, lon: 12.5, radius_km: 0 });
    await f.call("POST", "/api/movements/homes", { label: "X", lat: 41.9, lon: 12.5, end_date: "nope" });
    await f.call("PUT", "/api/movements/homes/1", { label: "Casa Demo", lat: 45.46, lon: 9.19, radius_km: 40 });
    await f.call("PUT", "/api/movements/homes/999", { label: "Casa Demo", lat: 45.46, lon: 9.19 });
    await f.call("PUT", "/api/movements/homes/1", { label: "Casa Demo", lat: 145.46, lon: 9.19 });
    await f.call("GET", "/api/movements/homes");
    await f.call("GET", "/api/movements/trips");
    await f.call("GET", "/api/movements/highlights");
    await f.call("DELETE", "/api/movements/homes/1");
    await f.call("DELETE", "/api/movements/homes/1");
    await f.call("PUT", "/api/movements/fuel/prices/2026-11", { eur_per_litre: 1.799 });
    await f.call("PUT", "/api/movements/fuel/prices/2026-13", { eur_per_litre: 1.799 });
    await f.call("PUT", "/api/movements/fuel/prices/2026-11", { eur_per_litre: 0 });
    await f.call("GET", "/api/movements/fuel/prices");
    await f.call("GET", "/api/movements/fuel?year=2026");
    const square = [[9.0, 45.3], [9.4, 45.3], [9.4, 45.6], [9.0, 45.6], [9.0, 45.3]];
    await f.call("POST", "/api/movements/selection", { polygon: square });
    await f.call("POST", "/api/movements/selection", { polygon: square, date_from: "2026-11-01", modes: ["in_bus"], category: "Groceries" });
    await f.call("POST", "/api/movements/selection", { polygon: [[1, 2], [3, 4], [5, 6]] });
    await f.call("POST", "/api/movements/selection", { polygon: [[1, 2, 3], [3, 4], [5, 6], [1, 2]] });
    expectSnapshot("api_write", "movement_writes", f.steps);
  });

  it("trip_flag_suggestions", async () => {
    const f = new Flow(await demoWorld());
    const lisbona: [number, number] = [38.72, -9.14];
    const porto: [number, number] = [41.15, -8.61];
    const segments = [];
    for (const day of ["2026-09-26", "2026-09-27", "2026-09-29"]) {
      segments.push({ startTime: `${day}T09:00:00.000+01:00`, endTime: `${day}T12:00:00.000+01:00`,
        activity: { start: { latLng: ll(lisbona) }, end: { latLng: ll(porto) }, distanceMeters: 120000, topCandidate: { type: "IN_PASSENGER_VEHICLE" } } });
      segments.push({ startTime: `${day}T12:30:00.000+01:00`, endTime: `${day}T23:00:00.000+01:00`,
        visit: { hierarchyLevel: 0, topCandidate: { placeLocation: { latLng: ll(porto) } } } });
    }
    await f.upload("/api/movements/import", "export.json", pyDumpsLike({ [KEY]: segments }));
    await f.call("GET", "/api/movements/trip-flags/suggestions");
    await f.call("POST", "/api/movements/trip-flags", { start_date: "2026-09-26", end_date: "2026-09-29" });
    await f.call("GET", "/api/movements/trip-flags/suggestions");
    await f.call("GET", "/api/movements/fuel?exclude_flags=true");
    await f.call("GET", "/api/movements/trips");
    expectSnapshot("api_write", "trip_flag_suggestions", f.steps);
  });

  it("startup: seeds the defaults and purges old usage events", async () => {
    const w = await emptyWorld();
    // The tables exist (migrations); start-up has not run yet.
    await w.sql("INSERT INTO ui_events (ts, kind, page) VALUES ('2026-01-01T00:00:00+00:00', 'page_view', '/old')");
    await w.sql("INSERT INTO ui_events (ts, kind, page) VALUES ('2026-11-01T00:00:00+00:00', 'page_view', '/new')");
    const status = (await w.request("GET", "/api/sync/status")).status;
    const pages = (await w.sql<{ page: string }>("SELECT page FROM ui_events")).map((r) => r.page);
    const expected = snapshot("api_write", "startup");
    // The Python app also started and stopped its sync thread; a Worker has a cron trigger instead.
    expect({ status, remaining_events: pages }).toEqual({ status: expected.status, remaining_events: expected.remaining_events });
  });
});
