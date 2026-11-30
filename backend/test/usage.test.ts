/** Local usage monitoring: validation/redaction, retention, toggle, summary, privacy walls. */
import { describe, expect, it } from "vitest";
import { ACTIONS, FORMS } from "../src/data/usageCatalog";
import { MAX_BATCH, normalizePage, recordEvents, sanitizeEvent } from "../src/services/usage";
import { getSchema, runSql } from "../src/tools/finance";
import { emptyWorld } from "./demo";

const ev = (kw: Record<string, unknown> = {}) => ({ kind: "page_view", page: "/dashboard", session: "abcdef0123456789", ...kw });

describe("usage", () => {
  it("reduces pages to their path and ids", () => {
    expect(normalizePage("/transactions?q=SUPERMERCATO&amount=42")).toBe("/transactions");
    expect(normalizePage("/wealth/accounts#top")).toBe("/wealth/accounts");
    expect(normalizePage("/accounts/123/")).toBe("/accounts/:id");
    expect(normalizePage("/movements/45.46,9.19")).toBeNull();
    expect(normalizePage("/cerca/pagamento affitto")).toBeNull();
    expect(normalizePage("https://example.com/")).toBeNull();
  });

  for (const target of ["Conto Demo", "spesa-1234", "stale.save 42.10", "45.4642,9.19", "x".repeat(60), ""]) {
    it(`drops a private target: ${JSON.stringify(target).slice(0, 20)}`, () => {
      expect(sanitizeEvent(ev({ kind: "action", target }))).toBeNull();
    });
  }

  it("never stores unknown fields or kinds", async () => {
    const w = await emptyWorld();
    const c = await w.container();
    const result = await recordEvents(c, [
      ev({ kind: "action", target: "stale.save", amount: 1491.5, description: "AFFITTO", lat: 45.46, query: "?q=x" }),
      ev({ kind: "keystroke", target: "a" }), { kind: "page_view", page: "not-a-path" }, "garbage"]);
    expect(result).toEqual({ accepted: 1, dropped: 3, enabled: true });
    const stored = await w.sql("SELECT * FROM ui_events ORDER BY id");
    expect(stored.length).toBe(1);
    for (const secret of ["1491", "AFFITTO", "45.46", "?q="]) expect(JSON.stringify(stored).includes(secret)).toBe(false);
  });

  it("rounds the viewport and validates the theme", () => {
    const e = sanitizeEvent(ev({ kind: "env", vw: 377, vh: 813, theme: "synthwave/dark" }))!;
    expect([e.vw, e.vh, e.theme]).toEqual([380, 810, "synthwave/dark"]);
    expect(sanitizeEvent(ev({ kind: "env", theme: "<script>" }))!.theme).toBeNull();
  });

  it("keeps only kind, source and status of errors", () => {
    const e = sanitizeEvent(ev({ kind: "error", target: "typeerror", source: "window", status: 500, message: "Cannot read amount 1491 of Conto Demo" }))!;
    expect([e.target, e.ref, e.status]).toEqual(["typeerror", "window", 500]);
    expect("message" in e).toBe(false);
  });

  it("deletes events older than 180 days", async () => {
    const w = await emptyWorld();
    const c = await w.container();
    await w.sql("INSERT INTO ui_events (ts, kind, page) VALUES ('2000-01-01T00:00:00+00:00', 'page_view', '/budgets')");
    await recordEvents(c, [ev()]);
    expect((await w.sql<{ page: string }>("SELECT page FROM ui_events")).map((r) => r.page)).toEqual(["/dashboard"]);
  });

  it("stops collecting when disabled", async () => {
    const w = await emptyWorld();
    await w.setting("usage_tracking_enabled", "false");
    expect(await w.json("POST", "/api/usage/events", { events: [ev()] })).toEqual({ accepted: 0, dropped: 0, enabled: false });
    expect((await w.json("GET", "/api/usage/summary")).events).toBe(0);
  });

  it("summarises and clears through the API", async () => {
    const w = await emptyWorld();
    const session = "0123456789abcdef";
    const events = [
      ev({ session, page: "/dashboard" }), ev({ session, page: "/wealth/accounts", ref: "/dashboard" }),
      ev({ session, kind: "action", page: "/wealth/accounts", target: "stale.save" }),
      ev({ session, kind: "form_start", page: "/budgets", target: "budget" }),
      ev({ session, kind: "form_abandon", page: "/budgets", target: "budget", duration_ms: 8000 }),
      ev({ session, page: "/budgets", ref: "/wealth/accounts" }), ev({ session, kind: "page_leave", page: "/budgets", duration_ms: 30000 }),
      ev({ session, kind: "error", page: "/budgets", target: "typeerror", source: "window" }),
      ev({ session, kind: "env", vw: 375, vh: 812, theme: "editorial/dark" })];
    expect((await w.json("POST", "/api/usage/events", { events })).accepted).toBe(9);
    const s = await w.json("GET", "/api/usage/summary?days=30");
    const pages = Object.fromEntries(s.pages.map((p: any) => [p.page, p]));
    expect([pages["/budgets"].views, pages["/budgets"].avg_seconds]).toEqual([1, 30]);
    expect(s.never_visited).toContain("Importa");
    expect(s.actions.find((a: any) => a.action === "stale.save").count).toBe(1);
    expect(s.forms[0]).toEqual({ form: "budget", label: "Nuovo/modifica budget", started: 1, submitted: 0, abandoned: 1 });
    expect(s.paths[0].steps).toEqual(["Il tuo quadro", "Patrimonio · Conti e saldi", "Budget"]);
    expect([s.error_total, s.viewports[0].bucket]).toEqual([1, "telefono (<768)"]);
    const md = await (await w.request("GET", "/api/usage/summary.md")).text();
    expect(md.startsWith("# Fuoco — riepilogo di utilizzo") && md.includes("Il tuo quadro")).toBe(true);
    expect((await w.json("DELETE", "/api/usage/events")).deleted).toBe(9);
    expect((await w.json("GET", "/api/usage/summary")).events).toBe(0);
  });

  it("caps the batch size", async () => {
    const w = await emptyWorld();
    expect((await w.request("POST", "/api/usage/events", { json: { events: Array(MAX_BATCH + 1).fill(ev()) } })).status).toBe(422);
  });

  it("hides ui_events from the SQL tools", async () => {
    const w = await emptyWorld();
    const c = await w.container();
    await recordEvents(c, [ev()]);
    expect((await getSchema(c, {})).tables.map((t) => t.name)).not.toContain("ui_events");
    for (const query of ["SELECT * FROM ui_events", "WITH x AS (SELECT page FROM UI_EVENTS) SELECT * FROM x"]) {
      expect(((await runSql(c, { query })) as { error: string }).error).toMatch(/not accessible/);
    }
  });

  it("has no chat or MCP tool reading usage", () => {
    const sources = import.meta.glob(["../src/tools/*.ts", "../src/mcp.ts", "../src/routes/chat.ts", "../src/services/movements/tools.ts"],
      { eager: true, query: "?raw", import: "default" }) as Record<string, string>;
    expect(Object.keys(sources).length).toBeGreaterThan(4);
    for (const [name, source] of Object.entries(sources)) {
      expect(/(from|join)\s+ui_events/i.test(source) || source.includes("services/usage"), name).toBe(false);
    }
  });

  it("knows every data-track id the frontend uses", () => {
    const files = import.meta.glob(["../../frontend/src/**/*.tsx", "!../../frontend/src/**/__tests__/**"],
      { eager: true, query: "?raw", import: "default" }) as Record<string, string>;
    const actions = new Set<string>();
    const forms = new Set<string>();
    for (const text of Object.values(files)) {
      for (const m of text.matchAll(/data-track="([^"]+)"/g)) actions.add(m[1]);
      for (const m of text.matchAll(/trackAction\('([^']+)'/g)) actions.add(m[1]);
      for (const m of text.matchAll(/data-track-form="([^"]+)"/g)) forms.add(m[1]);
    }
    expect(actions.size).toBeGreaterThan(0);
    expect([...actions].filter((a) => !(a in ACTIONS))).toEqual([]);
    expect([...forms].filter((f) => !(f in FORMS))).toEqual([]);
  });
});
