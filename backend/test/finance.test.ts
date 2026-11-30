/** Spending, cash flow, returns and goals agree across every surface (invented data). */
import { describe, expect, it } from "vitest";
import { IBTransactionsAdapter } from "../src/adapters/interactiveBrokers";
import type { Txn } from "../src/adapters/base";
import { recategoriseAll } from "../src/categoriser";
import { shift } from "../src/services/movements/core";
import { accountReturnsData, type BalanceRow } from "../src/services/analytics";
import { budgetRiskReport, fallbackInsights, findUncategorizedTransactions, monthlyReview } from "../src/services/assistant";
import { getMonthlyCashFlow, getNetWorthTrend, getSpendingByCategory } from "../src/tools/finance";
import { firstOfMonth, fresh, monthsAgo } from "./helpers";

const totalSpend = async (f: Awaited<ReturnType<typeof fresh>>) =>
  Object.fromEntries(await f.c.transactions.monthlyTotalSpend(f.today, await f.c.categories.transferNames()));
const byCategory = async (f: Awaited<ReturnType<typeof fresh>>) =>
  Object.fromEntries([...await f.c.transactions.monthlySpendByCategory(f.today, await f.c.categories.transferNames())].map(([k, v]) => [k, Object.fromEntries(v)]));
const returns = async (f: Awaited<ReturnType<typeof fresh>>) =>
  accountReturnsData(f.c, await f.c.balances.rows() as unknown as BalanceRow[], await f.c.transactions.flows());

describe("cash flow audit", () => {
  it("a card statement broken into purchases does not double the bank payment", async () => {
    const f = await fresh();
    const bank = await f.account("Synthetic bank", "EUR", "liquid");
    const card = await f.account("Synthetic card", "EUR", "credit_card");
    await f.tx(bank, f.today, -100, "Bills", { description: "Synthetic card statement" });
    const before = ((await getMonthlyCashFlow(f.c, { months: 1 })) as any).months.at(-1);
    expect(before.expenses - before.income).toBe(100);
    const payment = (await f.c.transactions.rows())[0].id as number;
    await f.c.transactions.updateCategory(payment, "Transfer");
    await f.tx(card, f.today, 100, "Transfer", { description: "Card payment received" });
    await f.tx(card, f.today, -60, "Groceries", { description: "Example groceries" });
    await f.tx(card, f.today, -60, "Travel", { description: "Example booking" });
    await f.tx(card, f.today, 20, "Travel", { description: "Example booking refund" });
    await recategoriseAll(f.c.transactions, [{ id: null, keyword: "synthetic card statement", category_name: "Transfer", match_field: "description", priority: 10 }]);
    const month = f.today.slice(0, 7);
    expect((await totalSpend(f))[month]).toBe(120);
    expect(Object.values(await byCategory(f)).reduce((s, v: any) => s + (v[month] ?? 0), 0)).toBe(120);
    expect(((await getSpendingByCategory(f.c, { months: 1 })) as any).total).toBe(120);
    const after = ((await getMonthlyCashFlow(f.c, { months: 1 })) as any).months.at(-1);
    const review = (await monthlyReview(f.c, month)).summary;
    expect([after.expenses, review.spending, after.income, review.income]).toEqual([120, 120, 20, 20]);
    expect(after.expenses - after.income).toBe(before.expenses - before.income);
  });

  it("every spending surface agrees with funding, trades, taxes, uncategorised and future rows", async () => {
    const f = await fresh();
    const bank = await f.account("Bank", "EUR", "liquid");
    const broker = await f.account("Broker", "EUR", "stocks");
    for (const [acc, value, category, description] of [[bank, 2000, "Income", "Salary"], [bank, -5000, "Investment", "Funding"],
      [broker, 5000, "Transfer", "Funding received"], [broker, -4000, "Trade", "Buy ETF"], [broker, 1000, "Trade", "Sell ETF"],
      [broker, 20, "Dividends", "Dividend"], [broker, -3, "Dividends", "Withholding"], [bank, -800, "Housing", "Rent"],
      [bank, -10, null, "Unknown"], [bank, 30, "Shopping", "Refund"]] as [number, number, string | null, string][]) {
      await f.tx(acc, f.today, value, category, { description });
    }
    await f.tx(bank, shift(f.today, 2), -999, "Housing", { description: "Future" });
    const month = f.today.slice(0, 7);
    const chat: any = await getSpendingByCategory(f.c, { months: 1 });
    const monthly = ((await getMonthlyCashFlow(f.c, { months: 1 })) as any).months.at(-1);
    const review = await monthlyReview(f.c, month);
    await f.w.request("POST", "/api/budgets", { json: { category_name: "__total__", monthly_amount: 1000 } });
    const budget = (await f.w.json("GET", "/api/budgets")).total_budget;
    expect([(await totalSpend(f))[month], chat.total, monthly.expenses, review.summary.spending, budget.spent]).toEqual([813, 813, 813, 813, 813]);
    expect((await byCategory(f)).Dividends[month]).toBe(3);
    expect(chat.categories.reduce((s: number, r: any) => s + r.total, 0)).toBe(813);
    expect([monthly.income, review.summary.income]).toEqual([2050, 2050]);
    expect((await fallbackInsights(f.c)).some((i) => i.body.includes("spending is €813"))).toBe(true);
  });

  it("a zero base-currency amount is not spending", async () => {
    const f = await fresh();
    await f.tx(await f.account("FX", "USD", "liquid"), f.today, -100, "Groceries", { base: 0 });
    expect(await totalSpend(f)).toEqual({});
    expect(await byCategory(f)).toEqual({});
  });

  it("projection averages use the same completed months, in base currency", async () => {
    const f = await fresh();
    const acc = await f.account("FX", "USD", "liquid");
    const start = monthsAgo(firstOfMonth(f.today), 3);
    for (const s of [0, 2]) {
      const day = monthsAgo(start, -s);
      await f.tx(acc, day, 1000, "Income", { base: 900 });
      await f.tx(acc, day, -100, null, { base: -90, description: "Uncategorized spend" });
      await f.tx(acc, day, -10000, "Investment", { base: -9000, description: "Transfer" });
    }
    await f.tx(acc, f.today, 100000, "Income", { description: "Partial month" });
    expect(await f.c.transactions.cashFlowAverages(f.today)).toEqual({ income: 600, income_median: 900, spending: 60, months: 3 });
    expect((await f.w.json("GET", "/api/transactions/monthly-spend")).monthly_spend).toBe(60);
    expect(await f.w.json("GET", "/api/transactions/avg-income")).toEqual({ mean: 600, median: 900 });
  });

  it("returns use external funding and time weights, not trade cash", async () => {
    const f = await fresh();
    const acc = await f.account("Broker", "EUR", "stocks");
    await f.balances([[acc, "2025-01-01", 10000, 10000], [acc, "2026-01-01", 18000, 18000]]);
    await f.tx(acc, "2025-01-01", 10000, "Transfer", { description: "Opening deposit already in snapshot" });
    await f.tx(acc, "2025-07-02", 5000, "Transfer", { description: "Midyear funding" });
    await f.tx(acc, "2025-07-03", -5000, "Trade", { description: "Purchase" });
    await f.tx(acc, "2025-10-01", 2000, "Trade", { description: "Sale" });
    await f.tx(acc, "2025-10-02", 50, "Dividends", { description: "Dividend" });
    await f.tx(acc, "2025-10-02", -5, "Dividends", { description: "Tax" });
    expect((await returns(f)).accounts[0].annual_return_pct).toBeCloseTo(24.0, 0);
  });

  it("the net-worth trend carries older accounts into the lookback", async () => {
    const f = await fresh();
    const a = await f.account("Slow", "EUR", "pension");
    const b = await f.account("Frequent", "EUR", "liquid");
    const m = firstOfMonth(f.today);
    await f.balances([[a, monthsAgo(m, 13), 100, 100], [b, monthsAgo(m, 2), 50, 50], [b, monthsAgo(m, 1), 60, 60]]);
    expect(((await getNetWorthTrend(f.c, { months: 3 })) as any).trend.map((r: any) => r.net_worth)).toEqual([150, 160]);
  });

  it("forecasts need two months, and count gaps as months", async () => {
    const f = await fresh();
    const acc = await f.account("Bank", "EUR", "liquid");
    await f.balances([[acc, "2025-01-01", 100, 100], [acc, "2025-01-15", 110, 110]]);
    expect((await f.w.request("GET", "/api/analytics/forecast")).status).toBe(422);
    await f.balances([[acc, "2025-03-01", 300, 300]]);
    await f.c.balances.delete(2);
    const result = await f.w.json("GET", "/api/analytics/forecast");
    expect([result.historical.length, result.monthly_growth]).toEqual([3, 100]);
  });

  it("a goal already reached is zero months away", async () => {
    const f = await fresh();
    await f.balances([[await f.account("Bank", "EUR", "liquid"), "2025-01-01", 10000, 10000]]);
    const r = await f.w.json("POST", "/api/analytics/fire", { target_amount: 5000, monthly_contribution: 0 });
    expect([r.months_to_target, r.years_to_target]).toEqual([0, 0]);
  });

  it("cleanup suggests from history and respects the rule's field", async () => {
    const f = await fresh();
    const acc = await f.account("Bank", "EUR", "liquid");
    await f.tx(acc, "2025-01-01", -1, "Groceries", { description: "Market" });
    await f.tx(acc, "2025-01-02", -2, null, { description: "Market" });
    await f.tx(acc, "2025-01-03", -3, null, { description: "Different merchant" });
    await f.rule("market", "Income", "reference");
    const groups = (await findUncategorizedTransactions(f.c)).groups;
    expect(groups.find((g: any) => g.merchant === "market")!.suggested_category).toBe("Groceries");
  });

  it("renaming a category keeps transfers excluded and rules linked", async () => {
    const f = await fresh();
    const acc = await f.account("Bank", "EUR", "liquid");
    const transfer = (await f.c.categories.all()).find((x) => x.name === "Transfer")!;
    await f.tx(acc, f.today, -1000, "Transfer");
    await f.rule("to savings", "Transfer");
    expect((await f.w.request("PUT", `/api/categories/${transfer.id}`, { json: { name: "Own accounts", is_transfer: true } })).status).toBe(200);
    expect((await f.c.transactions.rows())[0].category).toBe("Own accounts");
    expect((await f.c.categories.rules())[0].category_name).toBe("Own accounts");
    expect(await totalSpend(f)).toEqual({});
  });

  it("refuses rules that would match everything, and duplicate categories", async () => {
    const f = await fresh();
    for (const body of [{ keyword: " ", category_name: "Food" }, { keyword: "food", category_name: "Food", match_field: "typo" }]) {
      expect((await f.w.request("POST", "/api/categories/rules", { json: body })).status).toBe(422);
    }
    expect((await f.w.request("POST", "/api/categories", { json: { name: "Trade", is_transfer: true } })).status).toBe(409);
  });

  it("merchant rules never reclassify structural trades", async () => {
    const f = await fresh();
    const report = new TextEncoder().encode('<FlexQueryResponse><Trade netCash="-100" currency="EUR" symbol="SHOP" quantity="1" tradePrice="100" buySell="BUY" tradeDate="20250101"/></FlexQueryResponse>');
    const parsed = await IBTransactionsAdapter.parse({ data: report, accountId: 1, accountCurrency: "EUR", baseCurrency: "EUR", getRate: async () => 1, categorise: () => "Shopping" }) as Txn[];
    expect(parsed[0].category).toBe("Trade");
    await f.tx(await f.account("Broker", "EUR", "stocks"), "2025-01-01", -100, "Trade", { description: "BUY SHOP" });
    expect(await recategoriseAll(f.c.transactions, [{ id: null, keyword: "buy", category_name: "Shopping", match_field: "any", priority: 0 }])).toBe(0);
  });

  it("rollover budget risks use the same effective budget as the page", async () => {
    const f = await fresh();
    const acc = await f.account("Bank", "EUR", "liquid");
    await f.c.budgets.upsert({ id: null, category_name: "Groceries", monthly_amount: 100, rollover: true, start_month: monthsAgo(f.today, 1).slice(0, 7), active: true });
    await f.tx(acc, f.today, -80, "Groceries");
    expect((await f.w.json("GET", "/api/budgets")).budgets[0].effective).toBe(200);
    expect((await budgetRiskReport(f.c, f.today.slice(0, 7))).risks).toEqual([]);
  });
});

describe("accounts and FX", () => {
  it("creates, lists, renames and deactivates accounts", async () => {
    const f = await fresh();
    expect(await f.w.json("GET", "/api/accounts")).toEqual([]);
    const body = { name: "Checking", currency: "EUR", account_type: "liquid" };
    const created = await f.w.json("POST", "/api/accounts", body);
    expect([created.name, created.currency, created.active]).toEqual(["Checking", "EUR", true]);
    const dup = await f.w.request("POST", "/api/accounts", { json: body });
    expect([dup.status, (await dup.json() as any).detail]).toEqual([409, "Account name already exists"]);
    expect((await f.w.request("PATCH", `/api/accounts/${created.id}`, { json: { active: false } })).status).toBe(200);
    expect((await f.w.json("GET", "/api/accounts"))[0]).toEqual({ id: created.id, name: "Checking", currency: "EUR", account_type: "liquid", active: false });
    await f.w.request("PATCH", `/api/accounts/${created.id}`, { json: { name: "New", currency: "USD", account_type: "stocks", active: false } });
    expect((await f.w.json("GET", "/api/accounts"))[0].name).toBe("New");
    expect((await f.w.request("PATCH", "/api/accounts/999", { json: { active: false } })).status).toBe(404);
  });

  it("validates FX rates", async () => {
    const f = await fresh();
    expect((await f.w.request("PUT", "/api/accounts/fx-rates/USD", { json: { rate: 0.92 } })).status).toBe(200);
    expect((await f.w.json("GET", "/api/accounts/fx-rates")).find((r: any) => r.currency === "USD").rate_to_base).toBeCloseTo(0.92);
    for (const rate of [0, -1.5]) expect((await f.w.request("PUT", "/api/accounts/fx-rates/USD", { json: { rate } })).status).toBe(422);
  });
});

describe("goal planner", () => {
  const fire = async (f: Awaited<ReturnType<typeof fresh>>, body: Record<string, unknown>) => {
    const r = await f.w.request("POST", "/api/analytics/fire", { json: { target_amount: 10_000_000, ...body } });
    expect(r.status).toBe(200);
    return r.json() as Promise<any>;
  };

  it("validates inputs and needs data", async () => {
    const f = await fresh();
    for (const w of [0, -1]) expect((await f.w.request("POST", "/api/analytics/fire", { json: { target_amount: 1e6, withdrawal_rate_pct: w } })).status).toBe(422);
    expect((await f.w.request("POST", "/api/analytics/fire", { json: { target_amount: 1e6 } })).status).toBe(422);
    expect((await f.w.request("GET", "/api/analytics/forecast")).status).toBe(422);
  });

  it("projects from the current net worth", async () => {
    const f = await fresh();
    const acc = await f.w.json("POST", "/api/accounts", { name: "Test", currency: "EUR", account_type: "liquid" });
    await f.w.request("POST", "/api/balances", { json: { account_id: acc.id, date: "2024-01-01", amount_native: 50000, amount_base: 50000 } });
    const d = await fire(f, { target_amount: 1e6, annual_return_pct: 7, monthly_contribution: 500, withdrawal_rate_pct: 4, monthly_expenses: 2000 });
    expect(d.current_nw).toBeCloseTo(50000);
    expect(d.fire_number).toBeGreaterThan(0);
    expect(d.projection.length).toBeGreaterThan(0);
  });

  it("compounds at the effective annual rate, in today's money", async () => {
    const f = await fresh();
    await f.balances([[await f.account("Broker", "EUR", "stocks"), "2024-01-01", 1000, 1000]]);
    expect((await fire(f, { annual_return_pct: 12, inflation_pct: 0, monthly_contribution: 0 })).projection[11].amount).toBeCloseTo(1120, 2);
    const real = await fire(f, { annual_return_pct: 7, inflation_pct: 2, monthly_contribution: 0 });
    expect(real.projection[11].amount).toBeCloseTo((1000 * 1.07) / 1.02, 2);
    expect(real.real_return_pct).toBeCloseTo((1.07 / 1.02 - 1) * 100, 2);
  });

  it("grows cash at the cash rate and invests contributions", async () => {
    const f = await fresh();
    const bank = await f.account("Bank", "EUR", "liquid");
    const broker = await f.account("Broker", "EUR", "stocks");
    await f.balances([[bank, "2024-01-01", 1000, 1000], [broker, "2024-01-01", 1000, 1000]]);
    const d = await fire(f, { annual_return_pct: 10, cash_return_pct: 0, inflation_pct: 0, monthly_contribution: 0 });
    expect([d.cash, d.invested]).toEqual([1000, 1000]);
    expect(d.projection[11].amount).toBeCloseTo(2100, 2);
    expect(d.blended_real_return_pct).toBeCloseTo(5, 2);
  });

  it("detects payroll contributions into accounts without transactions", async () => {
    const f = await fresh();
    const bank = await f.account("Bank", "EUR", "liquid");
    const pension = await f.account("Pension", "EUR", "pension");
    const yearAgo = monthsAgo(f.today, 12);
    await f.balances([[bank, yearAgo, 1000, 1000], [pension, yearAgo, 10000, 10000], [pension, f.today, 10000 * 1.07 + 1200, 10000 * 1.07 + 1200]]);
    const month = monthsAgo(firstOfMonth(f.today), 2);
    await f.tx(bank, month, 2400, "Income");
    await f.tx(bank, month, -1200, "Groceries");
    await f.tx(bank, month, 120, "Dividends");
    await f.tx(bank, month, -600, "Transfer");
    const s = (await fire(f, { annual_return_pct: 7 })).detected_savings;
    expect(s.months).toBe(2);
    expect(s.from_transactions).toBeCloseTo(600);
    expect(s.to_untracked_accounts).toBeCloseTo(-300);
    const row = s.untracked_accounts.find((u: any) => u.account === "Pension");
    expect(Math.abs(row.monthly - 100) / 100).toBeLessThan(0.02);
    expect(s.total).toBeCloseTo(300 + row.monthly, 2);
  });

  it("detected returns ignore unfunded history, untracked accounts and short periods", async () => {
    const f = await fresh();
    const broker = await f.account("Broker", "EUR", "stocks");
    const espp = await f.account("ESPP", "EUR", "stocks");
    await f.balances([[broker, "2023-01-01", 1000, 1000], [broker, "2024-01-01", 10000, 10000], [broker, "2025-01-01", 11000, 11000],
      [espp, "2024-01-01", 1000, 1000], [espp, "2025-01-01", 5000, 5000]]);
    await f.tx(broker, "2024-01-01", 9000, "Transfer");
    const r = await returns(f);
    expect(r.accounts.map((a: any) => a.account)).toEqual(["Broker"]);
    expect(r.accounts[0].annual_return_pct).toBeCloseTo(10, 0);
    expect(r.excluded).toEqual([{ account: "ESPP", account_type: "stocks", reason: "no_transactions" }]);
    const g = await fresh();
    const b2 = await g.account("Broker", "EUR", "stocks");
    await g.balances([[b2, "2025-01-01", 1000, 1000], [b2, "2025-02-01", 1030, 1030]]);
    await g.tx(b2, "2025-01-01", 1000, "Transfer");
    const short = await returns(g);
    expect([short.accounts, short.excluded[0].reason]).toEqual([[], "short_history"]);
  });
});
