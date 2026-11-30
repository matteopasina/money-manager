/** test_golden_tools + test_golden_privacy: the chat loop driven by a fake LLM
 * that calls every tool; tool results, schemas and edge cases; no coordinates
 * in any movement tool output; secrets write-only and encrypted at rest. */
import { describe, expect, it } from "vitest";
import { completion, demoWorld, toolCall, type World } from "./demo";
import { expectSnapshot, snapshot } from "./snapshots";

const BLOCKED = ["app_settings", "movement_segments", "movement_visits", "movement_days", "movement_places", "movement_homes", "ui_events"];
type Case = [string, Record<string, unknown>];

const CASES: Case[] = [
  ["get_net_worth_summary", {}], ["get_account_balances", {}], ["get_spending_by_category", {}],
  ["get_spending_by_category", { months: 1 }], ["get_spending_by_category", { months: 12 }],
  ["get_monthly_cash_flow", {}], ["get_monthly_cash_flow", { months: 2 }],
  ["get_recent_transactions", {}], ["get_recent_transactions", { limit: 3 }],
  ["get_recent_transactions", { limit: 5, category: "food" }], ["get_recent_transactions", { limit: 5, account: "carta" }],
  ["get_recent_transactions", { limit: 5, category: "Groceries", account: "conto" }],
  ["get_net_worth_trend", {}], ["get_net_worth_trend", { months: 3 }], ["get_schema", {}],
  ["run_sql", { query: "SELECT name, currency FROM accounts ORDER BY id" }],
  ["run_sql", { query: "with t as (select category, count(*) n from transactions group by category) select * from t order by n desc, category limit 3;" }],
  ["run_sql", { query: "SELECT id FROM transactions ORDER BY id" }], ["run_sql", { query: "" }],
  ["run_sql", { query: "SELECT 1; SELECT 2" }], ["run_sql", { query: "DELETE FROM transactions" }],
  ["run_sql", { query: "PRAGMA table_info(accounts)" }], ["run_sql", { query: "SELECT * FROM no_such_table" }],
  ...BLOCKED.map((t): Case => ["run_sql", { query: `SELECT * FROM ${t}` }]),
  ["run_sql", { query: "SELECT key FROM main.APP_SETTINGS" }],
  ["get_movement_summary", {}], ["get_movement_summary", { level: "city", limit: 2 }],
  ["get_movement_summary", { level: "region", date_from: "2026-09-01", date_to: "2026-10-31", modes: ["flying"] }],
  ["get_movement_summary", { level: "city", category: "Food" }], ["get_movement_summary", { level: "place" }],
  ["get_trips", {}], ["get_trips", { date_from: "2026-10-01", limit: 1 }],
  ["get_movement_highlights", {}], ["get_movement_highlights", { date_from: "2026-09-01", date_to: "2026-09-30" }],
  ["get_fuel_report", {}], ["get_fuel_report", { year: 2025, exclude_flags: false }], ["get_trip_flag_suggestions", {}],
  ["preview_reapply_keyword_rules", {}], ["preview_reapply_keyword_rules", { limit: 1 }],
  ["create_category", { name: "Animali", color: "#112233", is_income: false }], ["create_category", { name: "animali" }],
  ["create_category", { name: " " }], ["create_category", { name: "Colore", color: "red" }],
  ["create_keyword_rule", { keyword: "TRATTORIA FINTA", category_name: "food", match_field: "description", priority: 3 }],
  ["create_keyword_rule", { keyword: "trattoria finta", category_name: "Food", match_field: "description" }],
  ["create_keyword_rule", { keyword: "", category_name: "Food" }], ["create_keyword_rule", { keyword: "x", category_name: "Missing" }],
  ["create_keyword_rule", { keyword: "x", category_name: "Food", match_field: "both" }],
  ["update_transaction_category", { transaction_id: 9, category_name: "Animali" }],
  ["update_transaction_category", { transaction_id: 99999, category_name: "Food" }],
  ["update_transaction_category", { transaction_id: 9, category_name: "Missing" }],
  ["create_budget", { category_name: "animali", monthly_amount: 25, rollover: true }], ["create_budget", { category_name: "Animali", monthly_amount: 30 }],
  ["create_budget", { category_name: "__total__", monthly_amount: 3000 }], ["create_budget", { category_name: "Income", monthly_amount: 30 }],
  ["create_budget", { category_name: "Missing", monthly_amount: 30 }], ["create_budget", { category_name: "Bills", monthly_amount: 0 }],
  ["create_keyword_rule", { keyword: "bar demo", category_name: "Entertainment", priority: 1 }],
  ["preview_reapply_keyword_rules", { limit: 2 }], ["reapply_keyword_rules", {}], ["reapply_keyword_rules", { confirm: true }],
  ["preview_reapply_keyword_rules", {}],
];
const CHAT_ONLY: Case[] = [
  ["no_such_tool", {}], ["get_spending_by_category", { months: "many" }],
  ["update_transaction_category", { transaction_id: "abc", category_name: "Food" }],
  ["create_budget", { category_name: "Bills", monthly_amount: "lots" }], ["get_movement_summary", { level: "street" }],
  ["get_trips", { limit: "x" }], ["reapply_keyword_rules", { confirm: "yes" }],
];

async function chatResults(w: World, cases: Case[]) {
  const calls = cases.map(([name, args], i) => toolCall(i, name, args));
  const llm = w.fakeLlm([completion(null, calls), completion("Fatto.")]);
  const r = await w.request("POST", "/api/chat", { json: { messages: [{ role: "user", content: "Mostrami tutto" }], model: "demo/model" } });
  expect(r.status).toBe(200);
  const body = await r.json() as any;
  const tool = body.messages.filter((m: any) => m.role === "tool");
  expect(tool.map((m: any) => m.tool_call_id)).toEqual(cases.map((_, i) => `call_${i}`));
  return { body, llm, contents: tool.map((m: any) => m.content as string) };
}

describe("tools", () => {
  it("chat_tools", async () => {
    const w = await demoWorld();
    const all = [...CASES, ...CHAT_ONLY];
    const { body, llm, contents } = await chatResults(w, all);
    const [first, second] = llm.requests;
    expect(first.tools).toEqual(second.tools);
    expectSnapshot("tools", "chat_tool_schemas", first.tools);
    const { tools: _t, ...request } = first;
    expectSnapshot("tools", "chat_request", request);
    expectSnapshot("tools", "chat_reply", { reply: body.reply, n_messages: body.messages.length });
    // The model reads JSON: compared as values (TS prints 5.0 as 5).
    const expected = snapshot("tools", "chat_tool_results") as { tool: string; args: unknown; content: string }[];
    const actual = all.map(([tool, args], i) => ({ tool, args, content: JSON.parse(contents[i]) }));
    expect(actual).toEqual(expected.map((e) => ({ ...e, content: JSON.parse(e.content) })));
  });

  it("chat_edge_cases", async () => {
    const w = await demoWorld();
    const out: Record<string, unknown> = {};
    w.fakeLlm([new Error("provider down")]);
    let r = await w.request("POST", "/api/chat", { json: { messages: [], model: "demo/model" } });
    out.provider_error = { status: r.status, body: await r.json() };
    let llm = w.fakeLlm([completion(null, [toolCall(0, "get_account_balances", {})])]);
    r = await w.request("POST", "/api/chat", { json: { messages: [{ role: "user", content: "loop" }], model: "demo/model" } });
    out.ran_out_of_rounds = { status: r.status, body: await r.json(), llm_calls: llm.requests.length };
    await w.setting("llm_api_key", "test-not-a-real-key");
    llm = w.fakeLlm([completion(null)]);
    r = await w.request("POST", "/api/chat", { json: { messages: [{ role: "user", content: "ciao" }], model: "openai/gpt-6-luna",
      page_context: "Pagina: Budget (dati di prova)" } });
    const req = llm.requests[0];
    out.luna_with_key_and_context = { status: r.status, body: await r.json(), kwargs: Object.keys(req).sort(),
      reasoning_effort: req.reasoning_effort ?? null, allowed_openai_params: req.allowed_openai_params ?? null,
      api_key_sent: req.api_key === "test-not-a-real-key", system: req.messages[0].content };
    r = await w.request("POST", "/api/chat", { json: { messages: [], model: "x", api_key: "ignored" } });
    out.client_api_key_ignored = { status: r.status, api_key_sent: llm.requests.at(-1)!.api_key };
    r = await w.request("POST", "/api/chat", { json: { model: "x" } });
    out.missing_messages = { status: r.status, body: await r.json() };
    expectSnapshot("tools", "chat_edge_cases", out);
  });

  it("ai_insights", async () => {
    const w = await demoWorld();
    const payload = { insights: [
      { title: "Spesa stabile", body: "Nessuna variazione rilevante.", severity: "good", action_label: "Approfondisci", action_prompt: "Spiega la mia spesa" },
      { title: "Solo titolo", body: "Corpo" }, ...Array.from({ length: 5 }, (_, i) => ({ title: `Extra ${i}`, body: "x" }))] };
    const llm = w.fakeLlm([completion(JSON.stringify(payload))]);
    const ai = await w.json("GET", "/api/assistant/insights");
    const req = llm.requests[0];
    const out: Record<string, unknown> = { ai, request: { model: req.model, response_format: req.response_format,
      system: req.messages[0].content, context: JSON.parse(req.messages[1].content) } };
    w.fakeLlm([completion("not json")]);
    out.bad_json_falls_back = await w.json("GET", "/api/assistant/insights");
    w.fakeLlm([completion(JSON.stringify({ insights: [{ title: "x", body: "y", severity: "loud" }] }))]);
    out.invalid_severity_falls_back = (await w.json("GET", "/api/assistant/insights")).insights[0].title;
    await w.setting("llm_model", "");
    out.no_model = await w.json("GET", "/api/assistant/insights");
    expectSnapshot("tools", "ai_insights", out);
  });
});

// ── privacy ──

const MOVEMENT_TOOLS = new Set(["get_movement_summary", "get_trips", "get_movement_highlights", "get_fuel_report", "get_trip_flag_suggestions", "run_sql", "get_schema"]);

function coordinateFields(obj: unknown, out: string[] = []): string[] {
  if (Array.isArray(obj)) obj.forEach((v) => coordinateFields(v, out));
  else if (obj && typeof obj === "object") {
    for (const [k, v] of Object.entries(obj)) {
      const numeric = typeof v === "number" || (Array.isArray(v) && v.length > 0 && typeof v[0] !== "string");
      if (["lat", "lon", "coords", "bbox"].includes(k) || (["from", "to"].includes(k) && numeric)) out.push(k);
      coordinateFields(v, out);
    }
  }
  return out;
}

describe("privacy", () => {
  it("no coordinates in chat tool output", async () => {
    const w = await demoWorld();
    const values = new Set<string>();
    for (const q of ["SELECT lat, lon FROM movement_visits", "SELECT start_lat, start_lon FROM movement_segments",
      "SELECT end_lat, end_lon FROM movement_segments", "SELECT lat, lon FROM movement_days"]) {
      for (const r of await w.sql<Record<string, number>>(q)) for (const v of Object.values(r)) values.add(String(v));
    }
    const coords = [...values].filter((v) => v.includes(".") && v.split(".")[1].length >= 2);
    expect(coords.length).toBeGreaterThan(0);
    expect(coordinateFields(await w.json("GET", "/api/movements/map?zoom=12")).length).toBeGreaterThan(0);
    const all = [...CASES, ...CHAT_ONLY];
    const { contents } = await chatResults(w, all);
    all.forEach(([name], i) => {
      if (!MOVEMENT_TOOLS.has(name)) return;
      expect(coordinateFields(JSON.parse(contents[i])), name).toEqual([]);
      expect(/"key": "(place|cell):/.test(contents[i]), name).toBe(false);
      for (const v of coords) expect(new RegExp(`(?<![\\d.])${v.replace(".", "\\.")}(?!\\d)`).test(contents[i]), `${name} ${v}`).toBe(false);
    });
  });

  it("secrets are never returned and are encrypted at rest", async () => {
    const w = await demoWorld();
    const secrets: Record<string, string> = {
      enablebanking_private_key: `-----BEGIN ${"PRIVATE"} KEY-----test-only-----END ${"PRIVATE"} KEY-----`,
      binance_api_secret: "test-binance-secret-value", ib_token: "test-ib-token-value", llm_api_key: "test-llm-key-value",
    };
    for (const [k, v] of Object.entries(secrets)) await w.setting(k, v);
    const r = await w.request("GET", "/api/settings");
    const text = await r.text();
    const body = JSON.parse(text);
    const stored = Object.fromEntries((await w.sql<{ key: string; value: string }>("SELECT key, value FROM app_settings")).map((x) => [x.key, x.value]));
    for (const [k, v] of Object.entries(secrets)) {
      expect(body[k]).toBe("__secret__");
      expect(text.includes(v)).toBe(false);
      expect(stored[k].startsWith("enc:") && !stored[k].includes(v)).toBe(true);
    }
  });

  it("plaintext secrets are encrypted on start-up", async () => {
    const w = await demoWorld();
    await w.sql("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('ib_token', 'test-legacy-plain')");
    await w.sql("DELETE FROM app_settings WHERE key = '_seed_version'");
    const { resetStartup } = await import("../src/app");
    resetStartup();
    await w.request("GET", "/api/sync/status");
    const stored = (await w.sql<{ value: string }>("SELECT value FROM app_settings WHERE key = 'ib_token'"))[0].value;
    expect(stored.startsWith("enc:")).toBe(true);
    expect(await w.secrets.decrypt(stored)).toBe("test-legacy-plain");
  });
});

// ── MCP: the same tools for outside AI clients ──

async function mcpCall(w: World, name: string, args: Record<string, unknown>) {
  const r = await w.json("POST", "/api/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  expect(r.result.content.length).toBe(1);
  expect(r.result.content[0].type).toBe("text");
  return r.result.content[0].text as string;
}

describe("mcp", () => {
  it("lists the tools", async () => {
    const w = await demoWorld();
    const init = await w.json("POST", "/api/mcp", { jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    expect(init.result.serverInfo.name).toBe("fuoco");
    const list = await w.json("POST", "/api/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expectSnapshot("tools", "mcp_tools", list.result.tools);
    expect((await w.request("POST", "/api/mcp", { json: { jsonrpc: "2.0", method: "notifications/initialized" } })).status).toBe(202);
  });

  it("returns what the chat returns for the same calls", async () => {
    const chat = (await chatResults(await demoWorld(), CASES)).contents.map((c: string) => JSON.parse(c));
    const w = await demoWorld();
    const mcp: unknown[] = [];
    for (const [name, args] of CASES) mcp.push(JSON.parse(await mcpCall(w, name, args)));
    const mismatches = CASES.map(([name], i) => [i, name]).filter(([i]) => JSON.stringify(chat[i as number]) !== JSON.stringify(mcp[i as number]));
    expect(mismatches).toEqual([]);
  });

  it("coerces arguments and reports bad calls", async () => {
    const w = await demoWorld();
    expect(JSON.parse(await mcpCall(w, "reapply_keyword_rules", { confirm: "yes" })).ok).toBe(true);
    const unknown = await w.json("POST", "/api/mcp", { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "nope", arguments: {} } });
    expect(unknown.error.code).toBe(-32602);
    const missing = await w.json("POST", "/api/mcp", { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "run_sql", arguments: {} } });
    expect(missing.error.message).toMatch(/query/);
  });

  it("never returns coordinates", async () => {
    const w = await demoWorld();
    for (const [name, args] of CASES) {
      if (!MOVEMENT_TOOLS.has(name)) continue;
      const text = await mcpCall(w, name, args);
      expect(coordinateFields(JSON.parse(text)), name).toEqual([]);
    }
  });
});
