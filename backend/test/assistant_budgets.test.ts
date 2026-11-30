/** Assistant endpoints, budget maths (rollover, totals, history, suggestions) and chat model options. */
import { describe, expect, it } from "vitest";
import { shiftMonth } from "../src/services/budgetMath";
import { completion } from "./demo";
import { type Fresh, fresh } from "./helpers";

let counter = 0;
const add = (f: Fresh, acc: number, day: string, amount: number, category: string | null, base?: number) =>
  f.c.transactions.insert([{ account_id: acc, date: day, description: `tx ${++counter} ${day} ${amount}`, amount, amount_base: base ?? null, category }]);

describe("assistant", () => {
  it("has no insights on an empty database, AI enabled by default", async () => {
    const f = await fresh();
    const d = await f.w.json("GET", "/api/assistant/insights");
    expect([d.insights, d.ai_enabled]).toEqual([[], true]);
  });

  it("falls back to deterministic insights", async () => {
    const f = await fresh();
    const acc = await f.account("Checking", "EUR", "liquid");
    await f.balances([[acc, "2026-07-01", 5000, 5000]]);
    await f.tx(acc, "2026-06-01", -120, "Groceries", { description: "Groceries" });
    await f.tx(acc, "2026-06-02", 2500, "Income", { description: "Salary" });
    for (let i = 3; i <= 7; i++) await f.tx(acc, `2026-06-0${i}`, -15, "Other", { description: `Unknown ${i}` });
    const insights = (await f.w.json("GET", "/api/assistant/insights")).insights;
    expect(insights.length).toBeGreaterThanOrEqual(2);
    for (const i of insights) expect(Object.keys(i)).toEqual(expect.arrayContaining(["title", "body", "severity", "action_label", "action_prompt"]));
  });

  it("groups the cleanup queue with rule suggestions", async () => {
    const f = await fresh();
    const acc = await f.account("Checking", "EUR", "liquid");
    await f.rule("spotify", "Entertainment");
    await f.tx(acc, "2026-07-01", -10, "Other", { description: "Spotify Premium" });
    await f.tx(acc, "2026-07-02", -16, null, { description: "Spotify Family" });
    await f.tx(acc, "2026-07-03", 2000, "Income", { description: "Salary" });
    const d = await f.w.json("GET", "/api/assistant/cleanup");
    expect([d.total, d.groups[0].suggested_category, d.groups[0].actions[0].type]).toEqual([2, "Entertainment", "create_keyword_rule"]);
  });

  it("counts every unknown transaction beyond the sample", async () => {
    const f = await fresh();
    const acc = await f.account("Checking", "EUR", "liquid");
    for (const [i, cat] of [[1, "Other"], [2, null], [3, ""]] as [number, string | null][]) await f.tx(acc, `2026-07-0${i}`, -i, cat, { description: `Unknown ${i}` });
    const d = await f.w.json("GET", "/api/assistant/cleanup?limit=1");
    expect([d.total, d.sampled, d.groups.reduce((s: number, g: any) => s + g.count, 0)]).toEqual([3, 1, 1]);
  });

  it("does not generalise bank labels or truncated merchants", async () => {
    const f = await fresh();
    const acc = await f.account("Checking", "EUR", "liquid");
    await f.tx(acc, "2026-07-01", -800, "Investment", { description: "Bonifico eseguito" });
    await f.tx(acc, "2026-07-02", -976, "Other", { description: "Bonifico eseguito" });
    await f.tx(acc, "2026-07-03", -10, "Sport", { description: "PAGO CON TARJETA // SPORT SHOP" });
    await f.tx(acc, "2026-07-04", -20, "Other", { description: "PAGO CON TARJETA // DENTIST" });
    for (const g of (await f.w.json("GET", "/api/assistant/cleanup")).groups) expect([g.suggested_category, g.actions]).toEqual([null, []]);
  });

  it("serialises a missing base amount", async () => {
    const f = await fresh();
    const acc = await f.account("Checking", "EUR", "liquid");
    await f.c.transactions.insert([{ account_id: acc, date: "2026-07-01", description: "Cash withdrawal", amount: -100, amount_base: null, category: "Other" },
      { account_id: acc, date: "2026-07-02", description: "Mystery income", amount: 25, amount_base: null, category: null }]);
    const d = await f.w.json("GET", "/api/assistant/cleanup");
    expect(d.total).toBe(2);
    expect(d.groups.some((g: any) => g.evidence.some((t: any) => t.amount_base === null))).toBe(true);
  });

  it("builds a structured monthly review", async () => {
    const f = await fresh();
    const acc = await f.account("Checking", "EUR", "liquid");
    await f.tx(acc, "2026-06-01", -80, "Groceries", { description: "Groceries old" });
    await f.tx(acc, "2026-07-01", 2500, "Income", { description: "Salary" });
    await f.tx(acc, "2026-07-02", -220, "Groceries", { description: "Groceries" });
    await f.tx(acc, "2026-07-03", -20, "Other", { description: "Unknown" });
    const d = await f.w.json("GET", "/api/assistant/review?month=2026-07");
    expect([d.period, d.summary.income, d.summary.spending, d.top_categories[0].category]).toEqual(["2026-07", 2500, 240, "Groceries"]);
    expect(d.sections.length).toBeGreaterThan(0);
  });
});

describe("budgets", () => {
  const month = (f: Fresh, offset: number) => shiftMonth(f.today.slice(0, 7), offset);
  const day = (f: Fresh, offset: number) => `${month(f, offset)}-15`;
  const create = async (f: Fresh, body: Record<string, unknown>) => (await f.w.json("POST", "/api/budgets", body)).id as number;
  const backdate = (f: Fresh, id: number, start: string) => f.w.sql("UPDATE budgets SET start_month = ? WHERE id = ?", start, id);
  const row = async (f: Fresh, id: number) => (await f.w.json("GET", "/api/budgets")).budgets.find((b: any) => b.id === id);

  it("lists, creates, rejects, updates and deletes", async () => {
    const f = await fresh();
    const empty = await f.w.json("GET", "/api/budgets");
    expect([empty.month, empty.budgets, empty.totals]).toEqual([month(f, 0), [], { budgeted: 0, effective: 0, spent: 0, remaining: 0 }]);
    const r = await f.w.request("POST", "/api/budgets", { json: { category_name: "Groceries", monthly_amount: 300 } });
    const created = await r.json() as any;
    expect([r.status, created.start_month, created.spent, created.carry, created.effective, created.pct]).toEqual([201, month(f, 0), 0, 0, 300, 0]);
    expect(created.category_color && !created.orphaned).toBeTruthy();
    for (const [body, status] of [[{ category_name: "Nope", monthly_amount: 10 }, 404], [{ category_name: "Income", monthly_amount: 10 }, 400],
      [{ category_name: "Transfer", monthly_amount: 10 }, 400], [{ category_name: "Food", monthly_amount: 0 }, 422],
      [{ category_name: "Groceries", monthly_amount: 100 }, 409]] as [Record<string, unknown>, number][]) {
      expect((await f.w.request("POST", "/api/budgets", { json: body })).status).toBe(status);
    }
    expect((await f.w.request("PUT", `/api/budgets/${created.id}`, { json: { category_name: "Groceries", monthly_amount: 250, rollover: true, active: false } })).status).toBe(200);
    const updated = await row(f, created.id);
    expect([updated.monthly_amount, updated.rollover, updated.active]).toEqual([250, true, false]);
    expect((await f.w.request("PUT", "/api/budgets/9999", { json: { category_name: "Groceries", monthly_amount: 1 } })).status).toBe(404);
    expect(await f.w.json("DELETE", `/api/budgets/${created.id}`)).toEqual({ ok: true });
    expect((await f.w.json("GET", "/api/budgets")).budgets).toEqual([]);
  });

  it("counts spending in base currency, without transfers, income or refunds", async () => {
    const f = await fresh();
    const acc = await f.account("Test", "EUR", "liquid");
    const id = await create(f, { category_name: "Groceries", monthly_amount: 200 });
    await add(f, acc, day(f, 0), -50, "Groceries");
    await add(f, acc, day(f, 0), -100, "Groceries", -90);
    const r = await row(f, id);
    expect([r.spent, r.remaining, r.pct]).toEqual([140, 60, 70]);
    const g = await fresh();
    const acc2 = await g.account("Test", "EUR", "liquid");
    const id2 = await create(g, { category_name: "Groceries", monthly_amount: 100 });
    for (const [amount, cat] of [[500, "Income"], [-300, "Transfer"], [-200, "Trade"], [-100, "Investment"], [30, "Groceries"]] as [number, string][]) {
      await add(g, acc2, day(g, 0), amount, cat);
    }
    expect((await row(g, id2)).spent).toBe(0);
  });

  it("carries rollover forward from the start month only", async () => {
    const f = await fresh();
    const acc = await f.account("Test", "EUR", "liquid");
    const id = await create(f, { category_name: "Groceries", monthly_amount: 100, rollover: true });
    await backdate(f, id, month(f, -2));
    await add(f, acc, day(f, -2), -60, "Groceries");
    await add(f, acc, day(f, -1), -130, "Groceries");
    await add(f, acc, day(f, 0), -20, "Groceries");
    const r = await row(f, id);
    expect([r.carry, r.effective, r.remaining]).toEqual([10, 110, 90]);
    const g = await fresh();
    const empty = await create(g, { category_name: "Groceries", monthly_amount: 100, rollover: true });
    await backdate(g, empty, month(g, -2));
    expect((await row(g, empty)).carry).toBe(200);
    const h = await fresh();
    const acc3 = await h.account("Test", "EUR", "liquid");
    const off = await create(h, { category_name: "Groceries", monthly_amount: 100 });
    await backdate(h, off, month(h, -2));
    await add(h, acc3, day(h, -1), -130, "Groceries");
    expect([(await row(h, off)).carry, (await row(h, off)).effective]).toEqual([0, 100]);
    await add(h, acc3, day(h, -3), -500, "Groceries");
    const newer = await create(h, { category_name: "Food", monthly_amount: 100, rollover: true });
    expect((await row(h, newer)).carry).toBe(0);
  });

  it("goes negative when overspent", async () => {
    const f = await fresh();
    const acc = await f.account("Test", "EUR", "liquid");
    const id = await create(f, { category_name: "Groceries", monthly_amount: 50, rollover: true });
    await backdate(f, id, month(f, -1));
    await add(f, acc, day(f, -1), -200, "Groceries");
    const r = await row(f, id);
    expect([r.carry, r.effective, r.pct]).toEqual([-150, -100, null]);
    expect(r.remaining).toBeLessThan(0);
  });

  it("returns history and suggestions", async () => {
    const f = await fresh();
    const acc = await f.account("Test", "EUR", "liquid");
    const id = await create(f, { category_name: "Groceries", monthly_amount: 100 });
    await backdate(f, id, month(f, -1));
    await add(f, acc, day(f, -1), -40, "Groceries");
    const h = await f.w.json("GET", "/api/budgets/history?months=4");
    expect(h.months).toEqual([month(f, -3), month(f, -2), month(f, -1), month(f, 0)]);
    const s = h.series.find((x: any) => x.id === id);
    expect([s.budget.slice(0, 3), s.spent[2]]).toEqual([[null, null, 100], 40]);
    const g = await fresh();
    const acc2 = await g.account("Test", "EUR", "liquid");
    await add(g, acc2, day(g, -1), -120, "Groceries");
    await add(g, acc2, day(g, -3), -60, "Groceries");
    await add(g, acc2, day(g, 0), -999, "Groceries");
    await add(g, acc2, day(g, -1), 500, "Income");
    const sug = Object.fromEntries((await g.w.json("GET", "/api/budgets/suggest")).suggestions.map((x: any) => [x.category_name, x]));
    expect([sug.Groceries.avg_monthly_spend, sug.Groceries.months_with_data, "Income" in sug, "Transfer" in sug]).toEqual([30, 2, false, false]);
  });

  it("the total budget counts all spending and stays out of category totals", async () => {
    const f = await fresh();
    const acc = await f.account("Test", "EUR", "liquid");
    expect((await f.w.request("POST", "/api/budgets", { json: { category_name: "__total__", monthly_amount: 1000 } })).status).toBe(201);
    expect((await f.w.request("POST", "/api/budgets", { json: { category_name: "__total__", monthly_amount: 500 } })).status).toBe(409);
    await add(f, acc, day(f, 0), -200, "Groceries");
    await add(f, acc, day(f, 0), -150, null);
    await add(f, acc, day(f, 0), -100, "Investment");
    await add(f, acc, day(f, 0), 500, "Income");
    let d = await f.w.json("GET", "/api/budgets");
    expect([d.total_budget.spent, d.total_budget.category_name, d.totals.spent]).toEqual([350, "__total__", 0]);
    await create(f, { category_name: "Groceries", monthly_amount: 200 });
    d = await f.w.json("GET", "/api/budgets");
    expect([d.totals.budgeted, d.total_budget.monthly_amount, d.budgets.length]).toEqual([200, 1000, 2]);
  });

  it("leaves inactive budgets out of the totals", async () => {
    const f = await fresh();
    const b1 = await create(f, { category_name: "Groceries", monthly_amount: 100 });
    await create(f, { category_name: "Food", monthly_amount: 50 });
    await f.w.request("PUT", `/api/budgets/${b1}`, { json: { category_name: "Groceries", monthly_amount: 100, rollover: false, active: false } });
    const d = await f.w.json("GET", "/api/budgets");
    expect([d.totals.budgeted, d.budgets.length, d.budgets.some((b: any) => !b.active)]).toEqual([50, 2, true]);
  });
});

describe("chat models", () => {
  for (const model of ["gpt-5.6-luna", "openai/gpt-5.6-luna", "gpt-6-luna", "openai/gpt-6-luna"]) {
    it(`${model} turns reasoning off for tool calls`, async () => {
      const f = await fresh();
      const llm = f.w.fakeLlm([completion("Done")]);
      expect((await f.w.request("POST", "/api/chat", { json: { model, messages: [{ role: "user", content: "Summarize my finances" }] } })).status).toBe(200);
      const req = llm.requests[0];
      expect([req.reasoning_effort, req.allowed_openai_params, req.tools.length > 0]).toEqual(["none", ["reasoning_effort", "tool_choice"], true]);
    });
  }

  it("other models keep their default reasoning", async () => {
    const f = await fresh();
    const llm = f.w.fakeLlm([completion("Done")]);
    await f.w.request("POST", "/api/chat", { json: { model: "gpt-5.5", messages: [{ role: "user", content: "Summarize my finances" }] } });
    expect(["reasoning_effort" in llm.requests[0], "allowed_openai_params" in llm.requests[0]]).toEqual([false, false]);
  });
});
