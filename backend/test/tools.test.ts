/** The assistant tools: run_sql guardrails, guarded writes, and one figure for
 * "spending" across the chat, the monthly review and the Budgets page. */
import { describe, expect, it } from "vitest";
import type { Container } from "../src/context";
import { monthlyReview } from "../src/services/assistant";
import { getSchema, getSpendingByCategory, runSql } from "../src/tools/finance";
import * as writes from "../src/tools/writes";
import { emptyWorld } from "./demo";

async function seeded(rows: { description: string; amount: number; category: string | null; date?: string; amount_base?: number; account?: number }[] = []) {
  const w = await emptyWorld();
  const c = await w.container();
  const acc = await c.accounts.add("Checking", "EUR", "liquid");
  await c.transactions.insert(rows.map((r, i) => ({ account_id: r.account ?? acc.id, date: r.date ?? `2026-06-0${(i % 9) + 1}`,
    description: r.description, amount: r.amount, amount_base: r.amount_base ?? r.amount, category: r.category })));
  return { w, c, acc };
}

const sql = (c: Container, query: string) => runSql(c, { query }) as Promise<any>;

describe("run_sql", () => {
  it("returns rows for SELECT and WITH", async () => {
    const { c } = await seeded([{ description: "Rent", amount: -800, category: "Housing" }, { description: "Salary", amount: 2000, category: "Income" }]);
    const out = await sql(c, "SELECT category, SUM(amount) AS total FROM transactions GROUP BY category ORDER BY category");
    expect(out.columns).toEqual(["category", "total"]);
    expect(Object.fromEntries(out.rows.map((r: any) => [r.category, r.total]))).toEqual({ Housing: -800, Income: 2000 });
    expect((await sql(c, "WITH e AS (SELECT amount FROM transactions WHERE amount < 0) SELECT SUM(amount) AS spent FROM e")).rows[0].spent).toBe(-800);
  });

  it("refuses writes, several statements, PRAGMA and ATTACH", async () => {
    const { c } = await seeded([{ description: "Rent", amount: -800, category: "Housing" }, { description: "Salary", amount: 2000, category: "Income" }]);
    for (const q of ["UPDATE transactions SET category='X'", "DELETE FROM transactions", "INSERT INTO categories(name) VALUES ('x')",
      "DROP TABLE transactions", "PRAGMA table_info(transactions)", "ATTACH DATABASE 'x.db' AS x",
      "WITH x AS (SELECT 1) DELETE FROM transactions"]) {
      expect((await sql(c, q)).error, q).toBeTruthy();
    }
    expect((await sql(c, "SELECT 1; DROP TABLE transactions")).error).toMatch(/single statement/);
    expect((await sql(c, "SELECT COUNT(*) AS n FROM transactions")).rows[0].n).toBe(2);
  });

  it("blocks the settings table and caps rows", async () => {
    const { c } = await seeded(Array.from({ length: 250 }, (_, i) => ({ description: `tx${i}`, amount: -(i + 1), category: "Food" })));
    expect((await sql(c, "SELECT value FROM app_settings WHERE key='llm_api_key'")).error).toMatch(/not accessible/);
    const out = await sql(c, "SELECT * FROM transactions");
    expect([out.row_count, out.truncated]).toEqual([200, true]);
    const names = (await getSchema(c, {})).tables.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["transactions", "budgets"]));
    expect(names).not.toContain("app_settings");
  });
});

describe("write tools", () => {
  it("does not duplicate a category", async () => {
    const { c } = await seeded();
    const first: any = await writes.createCategory(c, { name: "Subscriptions", color: "#C97B4A" });
    const second: any = await writes.createCategory(c, { name: "subscriptions", color: "#3F7A55" });
    expect([first.ok, first.created, second.ok, second.created]).toEqual([true, true, true, false]);
    expect((await c.categories.all()).filter((x) => x.name.toLowerCase() === "subscriptions").length).toBe(1);
  });

  it("moves a transaction only to an existing category", async () => {
    const { c } = await seeded([{ description: "Market", amount: -24, category: "Other" }]);
    await c.categories.upsert({ id: null, name: "Test Groceries", color: "#3F7A55", is_income: false, is_transfer: false });
    const id = (await c.transactions.rows())[0].id as number;
    const missing: any = await writes.updateTransactionCategory(c, { transaction_id: id, category_name: "Test Dining" });
    const updated: any = await writes.updateTransactionCategory(c, { transaction_id: id, category_name: "Test Groceries" });
    expect([missing.ok, /not found/.test(missing.error)]).toEqual([false, true]);
    expect([updated.ok, updated.transaction.old_category, updated.transaction.new_category]).toEqual([true, "Other", "Test Groceries"]);
  });

  it("refuses a budget on an income category", async () => {
    const { c } = await seeded();
    await c.categories.upsert({ id: null, name: "Test Salary", color: "#3F7A55", is_income: true, is_transfer: false });
    await c.categories.upsert({ id: null, name: "Test Groceries", color: "#B8842B", is_income: false, is_transfer: false });
    const rejected: any = await writes.createBudget(c, { category_name: "Test Salary", monthly_amount: 1000 });
    const created: any = await writes.createBudget(c, { category_name: "Test Groceries", monthly_amount: 400 });
    expect([rejected.ok, /income\/transfer/.test(rejected.error)]).toEqual([false, true]);
    expect([created.ok, created.created, created.budget.category_name]).toEqual([true, true, "Test Groceries"]);
  });

  it("re-applies rules only after preview and confirm, and only to matches", async () => {
    const { c } = await seeded([{ description: "Spotify Premium", amount: -10, category: "Other" }, { description: "BUY 3 ANX @ 10", amount: -30, category: "Trade" }]);
    await c.categories.upsert({ id: null, name: "Test Entertainment", color: "#C97B4A", is_income: false, is_transfer: false });
    await c.categories.upsertRule({ id: null, keyword: "spotify", category_name: "Test Entertainment", match_field: "any", priority: 0 });
    const preview: any = await writes.previewReapplyKeywordRules(c, { limit: 5 });
    const blocked: any = await writes.reapplyKeywordRules(c, {});
    const applied: any = await writes.reapplyKeywordRules(c, { confirm: true });
    expect([preview.ok, preview.total_changes, preview.sample[0].new_category]).toEqual([true, 1, "Test Entertainment"]);
    expect([blocked.ok, /confirm=true/.test(blocked.error)]).toEqual([false, true]);
    expect([applied.ok, applied.updated]).toEqual([true, 1]);
    expect(new Set((await c.transactions.rows()).map((r) => r.category))).toEqual(new Set(["Test Entertainment", "Trade"]));
  });
});

describe("spending consistency", () => {
  async function mixed() {
    const w = await emptyWorld();
    const c = await w.container();
    await c.fx.upsert("USDT", 0.92, c.clock.nowIso());
    const eur = await c.accounts.add("Checking", "EUR", "liquid");
    const usdt = await c.accounts.add("Crypto", "USDT", "crypto");
    const today = c.clock.today();
    await c.transactions.insert([
      { account_id: eur.id, date: today, description: "Supermarket", amount: -100, amount_base: -100, category: "Groceries" },
      { account_id: usdt.id, date: today, description: "Crypto card groceries", amount: -20, amount_base: -18.4, category: "Groceries" },
      { account_id: usdt.id, date: today, description: "Buy BTC", amount: -1000, amount_base: -920, category: "Investment" },
      { account_id: eur.id, date: today, description: "To savings", amount: -50, amount_base: -50, category: "Transfer" },
      { account_id: eur.id, date: today, description: "Salary", amount: 2000, amount_base: 2000, category: "Income" }]);
    return { w, c };
  }

  it("is the same figure on every surface, transfers and income excluded", async () => {
    const { w, c } = await mixed();
    const chat: any = await getSpendingByCategory(c, { months: 1 });
    expect(chat.total).toBeCloseTo(118.4);
    expect(chat.categories.map((x: any) => x.category)).toEqual(["Groceries"]);
    expect((await monthlyReview(c)).summary.spending).toBeCloseTo(118.4);
    expect((await w.request("POST", "/api/budgets", { json: { category_name: "Groceries", monthly_amount: 500, rollover: false } })).status).toBe(201);
    expect((await w.json("GET", "/api/budgets")).budgets.find((b: any) => b.category_name === "Groceries").spent).toBeCloseTo(118.4);
  });
});

describe("stock positions", () => {
  const YAHOO = "https://query1.finance.yahoo.com/v8/finance/chart/MSFT";
  const FX = "https://api.frankfurter.dev/v1/latest";

  it("values positions, keeps history and preserves balances on failure", async () => {
    const w = await emptyWorld();
    const c = await w.container();
    const a = (await c.accounts.add("Example Broker EUR", "EUR", "stocks")).id;
    const b = (await c.accounts.add("Example Broker USD", "USD", "stocks")).id;
    await c.balances.upsert([[a, "2026-01-01", 100, 100]]);
    expect((await w.request("PUT", `/api/stock-positions/${a}`, { json: { quantity: 12.5 } })).status).toBe(200);
    expect((await w.request("PUT", `/api/stock-positions/${b}`, { json: { quantity: 3.25 } })).status).toBe(200);
    const quote = { chart: { result: [{ meta: { symbol: "MSFT", currency: "USD", regularMarketPrice: 500, regularMarketTime: w.now / 1000 - 3600 } }] } };
    w.web.add("GET", YAHOO, { json: quote }).add("GET", FX, { json: { base: "USD", date: c.clock.today(), rates: { EUR: 0.9 } } });
    expect((await w.request("POST", "/api/stock-positions/sync")).status).toBe(200);
    expect((await w.request("POST", "/api/stock-positions/sync")).status).toBe(200);
    const rows = async () => (await w.sql<any>("SELECT account_id, date, amount_native, amount_base FROM balances ORDER BY date, account_id"))
      .map((r) => [r.account_id, r.date, r.amount_native, r.amount_base]);
    const before = await rows();
    expect(before.length).toBe(3);   // a repeated sync replaces the same day's valuation
    expect(before[0]).toEqual([a, "2026-01-01", 100, 100]);
    expect(before[1].slice(2)).toEqual([5625, 5625]);
    expect(before[2].slice(2)).toEqual([1625, 1462.5]);
    expect((await w.json("GET", "/api/stock-positions"))[1].quantity).toBe(3.25);
    w.web.reset().add("GET", YAHOO, { status: 503 });
    expect((await w.request("POST", "/api/stock-positions/sync")).status).toBe(502);
    expect(await rows()).toEqual(before);
  });

  it("validates positions and market data", async () => {
    const w = await emptyWorld();
    const c = await w.container();
    const bank = (await c.accounts.add("Bank", "EUR", "liquid")).id;
    expect((await w.request("PUT", "/api/stock-positions/99999", { json: { quantity: 1 } })).status).toBe(404);
    expect((await w.request("PUT", `/api/stock-positions/${bank}`, { json: { quantity: 1 } })).status).toBe(422);
    expect((await w.request("PUT", `/api/stock-positions/${bank}`, { json: { quantity: -1 } })).status).toBe(422);
    const meta = { symbol: "MSFT", currency: "EUR", regularMarketPrice: 500, regularMarketTime: w.now / 1000 };
    w.web.add("GET", YAHOO, { json: { chart: { result: [{ meta }] } } });
    await expect(c.msft.marketData(["EUR"])).rejects.toThrow(/currency/);
    w.web.reset().add("GET", YAHOO, { json: { chart: { result: [{ meta: { ...meta, currency: "USD", regularMarketTime: 0 } }] } } });
    await expect(c.msft.marketData(["EUR"])).rejects.toThrow(/stale/);
  });
});
