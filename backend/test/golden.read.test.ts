/** test_golden_api_read: every read endpoint on the demo DB, the empty
 * database, and analytics with an invented investment history. */
import { describe, expect, it } from "vitest";
import fixture from "./fixtures/demo.json";
import { asSnapshot, demoWorld, emptyWorld, type World } from "./demo";
import { expectSnapshot, snapshot } from "./snapshots";

/** monthly_review orders category_changes ties by name (Python's order was a set's). */
function sortReviewTies(body: any) {
  if (body && typeof body === "object" && "category_changes" in body) {
    body.category_changes = [...body.category_changes].sort((a: any, b: any) => b.change - a.change || (a.category < b.category ? -1 : 1));
  }
  return body;
}

describe("api_read", () => {
  for (const [name, url] of Object.entries(fixture.demo_gets as Record<string, string>)) {
    it(name, async () => {
      const w = await demoWorld();
      const out = await asSnapshot(await w.request("GET", url));
      if (name.startsWith("review")) out.body = sortReviewTies(out.body);
      expectSnapshot("api_read", name, out);
    });
  }

  it("country borders geojson", async () => {
    const w = await demoWorld();
    const r = await w.request("GET", "/api/movements/geo/countries");
    const body = await r.json() as any;
    const expected = snapshot("api_read", "movements_countries");
    expect({ status: r.status, features: body.features.length }).toEqual({ status: expected.status, features: expected.features });
  });

  it("empty database", async () => {
    const w = await emptyWorld();
    const out: Record<string, unknown> = {};
    for (const url of ["/api/accounts", "/api/balances", "/api/transactions", "/api/transactions/monthly-spend",
      "/api/transactions/avg-income", "/api/analytics/account-returns", "/api/analytics/forecast",
      "/api/assistant/insights", "/api/assistant/cleanup", "/api/assistant/review",
      "/api/assistant/budget-risks", "/api/assistant/keyword-rule-suggestions", "/api/budgets",
      "/api/budgets/history", "/api/budgets/suggest", "/api/sync/status", "/api/settings",
      "/api/movements/status", "/api/movements/highlights", "/api/movements/trips",
      "/api/movements/map?zoom=1", "/api/movements/fuel", "/api/movements/trip-flags/suggestions",
      "/api/usage/summary", "/api/stock-positions"]) {
      const r = await w.request("GET", url);
      out[url] = { status: r.status, body: await r.json() };
    }
    const r = await w.request("POST", "/api/analytics/fire", { json: { target_amount: 100000 } });
    out["POST /api/analytics/fire"] = { status: r.status, body: await r.json() };
    expectSnapshot("api_read", "empty_database", out);
  });

  it("analytics with investment history", async () => {
    const w = await demoWorld();
    await addInvestmentHistory(w);
    const out: Record<string, unknown> = {
      account_returns: await w.json("GET", "/api/analytics/account-returns"),
      forecast: await w.json("GET", "/api/analytics/forecast?months_ahead=6"),
      insights: await w.json("GET", "/api/assistant/insights"),
      monthly_spend: await w.json("GET", "/api/transactions/monthly-spend?months=24"),
      avg_income: await w.json("GET", "/api/transactions/avg-income"),
      transactions_wallet: await w.json("GET", "/api/transactions?account_id=5"),
    };
    const cases: Record<string, unknown> = {
      default: { target_amount: 500000 },
      reached: { target_amount: 1000 },
      contribution: { target_amount: 750000, monthly_contribution: 1500, monthly_expenses: 2000 },
      rates: { target_amount: 300000, annual_return_pct: 5, cash_return_pct: 0.5, inflation_pct: 3, withdrawal_rate_pct: 3.5 },
      never: { target_amount: 1e12, monthly_contribution: 0, annual_return_pct: -5 },
      zero_withdrawal: { target_amount: 1000, withdrawal_rate_pct: 0 },
      bad_rate: { target_amount: 1000, inflation_pct: -100 },
      missing_target: {},
    };
    for (const [name, params] of Object.entries(cases)) {
      const r = await w.request("POST", "/api/analytics/fire", { json: params });
      out[`fire_${name}`] = { status: r.status, body: await r.json() };
    }
    expectSnapshot("api_read", "analytics_investment_history", out);
  });
});

/** Extra invented history: broker deposits, trades and dividends, older checking transactions. */
async function addInvestmentHistory(w: World) {
  const id = async (name: string) => (await w.sql<{ id: number }>("SELECT id FROM accounts WHERE name = ?", name))[0].id;
  const broker = await id("Broker Demo");
  const checking = await id("Conto Demo");
  const wallet = await id("Wallet Demo");
  const rows: unknown[][] = [
    [broker, "2024-12-01", "DEPOSITO DEMO", 1000.0, 1000.0, "Transfer", "Deposits/Withdrawals"],
    [broker, "2025-03-03", "ACQUISTO TITOLO DEMO", -800.0, -800.0, "Trade", null],
    [broker, "2025-06-02", "DEPOSITO DEMO", 500.0, 500.0, "Transfer", "Deposits/Withdrawals"],
    [broker, "2025-07-15", "Cash Dividend DEMO", 42.5, 42.5, "Dividends", null],
    [broker, "2026-02-02", "PRELIEVO DEMO", -300.0, -300.0, "Transfer", "Deposits/Withdrawals"],
    [broker, "2026-05-15", "Cash Dividend DEMO", 51.0, 51.0, "Dividends", null],
    [checking, "2024-12-10", "STIPENDIO AZIENDA DEMO", 2600.0, 2600.0, "Income", null],
    [checking, "2025-02-11", "SUPERMERCATO ESEMPIO X", -61.3, -61.3, "Groceries", null],
    [checking, "2025-05-20", "GIROCONTO DEMO", -200.0, -200.0, "Transfer", null],
    [wallet, "2025-01-05", "DEPOSITO WALLET DEMO", 100.0, 92.0, "Transfer", null],
    [wallet, "2026-03-05", "ACQUISTO WALLET DEMO", -50.0, null, "Shopping", null],
  ];
  for (const r of rows) {
    await w.sql("INSERT INTO transactions (account_id, date, description, amount, amount_base, category, reference) VALUES (?,?,?,?,?,?,?)", ...r);
  }
}
