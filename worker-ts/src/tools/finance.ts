/** Read-only finance tools for the chat (port of backend/tools/finance.py). Amounts in base currency. */
import type { Container } from "../context";
import { addMonths } from "../dates";
import { placeholders } from "../db";
import { fsum, pyInt, pyRe, pyRound } from "../py";
import { type BalanceRow, latestPerAccount } from "../services/analytics";

/** Credentials, raw location history and the usage log never reach the LLM provider. */
export const SQL_BLOCKED_TABLES = ["app_settings", "movement_segments", "movement_visits", "movement_days", "movement_places",
  "movement_homes", "ui_events"];
const SQL_MAX_ROWS = 200;
type In = Record<string, any>;

const localToday = (c: Container) => c.clock.localNowIso().slice(0, 10);
const balancesUntilToday = async (c: Container) => {
  const today = localToday(c);
  return (await c.balances.rows() as unknown as BalanceRow[]).filter((r) => r.date <= today);
};
const range = (c: Container, months: number): [string, string] => {
  const end = localToday(c);
  return [addMonths(end, -months), end];
};
const total = (rows: BalanceRow[]) => fsum(rows.map((r) => r.amount_base));
const get = (inputs: In | null, k: string, d: unknown) => (inputs && k in inputs ? inputs[k] : d);

export async function getNetWorthSummary(c: Container, _inputs: In) {
  const rows = await balancesUntilToday(c);
  if (!rows.length) return { error: "No balance data" };
  const latest = latestPerAccount(rows);
  const byType = new Map<string, number>();
  for (const r of [...latest].sort((a, b) => (a.account_type < b.account_type ? -1 : a.account_type > b.account_type ? 1 : 0))) {
    byType.set(r.account_type, (byType.get(r.account_type) ?? 0) + r.amount_base);
  }
  const t = total(latest);
  const newest = rows.map((r) => r.date.slice(0, 10)).reduce((a, b) => (b > a ? b : a));
  const at = (months: number) => {
    const target = addMonths(newest, -months);
    const earlier = rows.filter((r) => r.date.slice(0, 10) <= target);
    return earlier.length ? total(latestPerAccount(earlier)) : null;
  };
  const m1 = at(1);
  const y1 = at(12);
  return {
    total: pyRound(t, 2), currency: await c.settings.baseCurrency(),
    by_type: Object.fromEntries([...byType].map(([k, v]) => [k, pyRound(v, 2)])),
    change_1_month: m1 !== null ? pyRound(t - m1, 2) : null, change_1_year: y1 !== null ? pyRound(t - y1, 2) : null,
  };
}

export async function getAccountBalances(c: Container, _inputs: In) {
  const rows = await balancesUntilToday(c);
  if (!rows.length) return { accounts: [] };
  const latest = latestPerAccount(rows).sort((a, b) => b.amount_base - a.amount_base);
  return {
    accounts: latest.map((r) => ({ account: r.account, type: r.account_type, currency: r.currency, amount_base: pyRound(r.amount_base, 2), as_of: r.date.slice(0, 10) })),
    currency: await c.settings.baseCurrency(),
  };
}

const BASE = "COALESCE(t.amount_base, t.amount)";

async function nonTransfer(c: Container): Promise<[string, string[]]> {
  const names = [...await c.categories.transferNames()].sort();
  return names.length ? [`(t.category IS NULL OR t.category NOT IN (${placeholders(names.length)}))`, names] : ["1=1", []];
}

export async function getSpendingByCategory(c: Container, inputs: In) {
  const months = pyInt(get(inputs, "months", 3));
  const [start, end] = range(c, months);
  const [where, params] = await nonTransfer(c);
  const rows = await c.db.all<{ category: string; spent: number }>(
    `SELECT COALESCE(NULLIF(t.category, ''), 'Uncategorized') AS category, -SUM(${BASE}) AS spent
     FROM transactions t WHERE t.date >= ? AND t.date <= ? AND ${BASE} < 0 AND ${where}
     GROUP BY 1 ORDER BY 1`, start, end, ...params);
  if (!rows.length) return { categories: [], total: 0, period_months: months };
  const t = fsum(rows.map((r) => r.spent));
  return {
    categories: [...rows].sort((a, b) => b.spent - a.spent).map((r) => ({ category: r.category, total: pyRound(r.spent, 2), pct: pyRound((r.spent / t) * 100, 1) })),
    total: pyRound(t, 2), period_months: months, currency: await c.settings.baseCurrency(),
  };
}

export async function getMonthlyCashFlow(c: Container, inputs: In) {
  const months = pyInt(get(inputs, "months", 6));
  const [start, end] = range(c, months);
  const [where, params] = await nonTransfer(c);
  const rows = await c.db.all<{ month: string; income: number | null; expenses: number | null }>(
    `SELECT substr(t.date, 1, 7) AS month,
            SUM(CASE WHEN ${BASE} > 0 THEN ${BASE} END) AS income,
            -SUM(CASE WHEN ${BASE} < 0 THEN ${BASE} END) AS expenses
     FROM transactions t WHERE t.date >= ? AND t.date <= ? AND ${where}
     GROUP BY 1 HAVING income IS NOT NULL OR expenses IS NOT NULL ORDER BY 1`, start, end, ...params);
  if ((await c.db.value("SELECT 1 FROM transactions t WHERE t.date >= ? AND t.date <= ? LIMIT 1", start, end)) === null) return { months: [] };
  return {
    months: rows.map((r) => {
      const income = r.income ?? 0;
      const expenses = r.expenses ?? 0;
      return { month: r.month, income: pyRound(income, 2), expenses: pyRound(expenses, 2), net: pyRound(income - expenses, 2) };
    }),
    currency: await c.settings.baseCurrency(),
  };
}

export async function getRecentTransactions(c: Container, inputs: In) {
  const limit = pyInt(get(inputs, "limit", 20));
  const category = get(inputs, "category", null);
  const account = get(inputs, "account", null);
  // Without filters only `limit` rows are read; filters match case-insensitively here.
  let rows: any[] = await c.transactions.rows({ limit: limit >= 0 && !category && !account ? limit : undefined });
  if (category) rows = rows.filter((r) => r.category !== null && r.category.toLowerCase() === String(category).toLowerCase());
  if (account) {   // a regular expression, as before
    const rx = pyRe(String(account).toLowerCase());
    rows = rows.filter((r) => rx.test((r.account || "").toLowerCase()));
  }
  const sliced = limit >= 0 ? rows.slice(0, limit) : rows.slice(0, rows.length + limit);
  return {
    transactions: sliced.map((r) => ({
      date: r.date, description: r.description, amount: pyRound(r.amount, 2),
      amount_base: pyRound(r.amount_base === null ? r.amount : r.amount_base, 2), category: r.category, account: r.account,
    })),
  };
}

export async function getNetWorthTrend(c: Container, inputs: In) {
  const months = pyInt(get(inputs, "months", 12));
  const rows = await balancesUntilToday(c);
  if (!rows.length) return { trend: [] };
  const last = new Map<string, Map<number, number>>();
  for (const r of [...rows].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))) {
    const m = r.date.slice(0, 7);
    if (!last.has(m)) last.set(m, new Map());
    last.get(m)!.set(r.account_id, r.amount_base);
  }
  const current = new Map<number, number>();
  const cutoff = addMonths(localToday(c), -months).slice(0, 7);
  const trend = [];
  for (const month of [...last.keys()].sort()) {
    for (const [a, v] of last.get(month)!) current.set(a, v);
    if (month >= cutoff) trend.push({ month, net_worth: pyRound(fsum([...current.keys()].sort((x, y) => x - y).map((a) => current.get(a)!)), 2) });
  }
  return { trend, currency: await c.settings.baseCurrency() };
}

export async function getSchema(c: Container, _inputs: In) {
  const rows = await c.db.all<{ name: string; sql: string }>(
    "SELECT name, sql FROM sqlite_master WHERE type='table' AND name <> 'sqlite_sequence' "
    + "AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name <> 'd1_migrations' ORDER BY name");
  return { tables: rows.filter((r) => !SQL_BLOCKED_TABLES.includes(r.name)).map((r) => ({ name: r.name, sql: r.sql })) };
}

const WRITE_WORDS = /\b(insert|update|delete|create|drop|alter|attach|detach|pragma|vacuum|reindex|analyze|savepoint|release|begin|commit|rollback)\b|\breplace\b(?!\s*\()/i;

/** SQLite's own message, without D1's "D1_ERROR: " prefix and ": SQLITE_<CODE>" suffix. */
export const sqliteMessage = (err: unknown): string =>
  String((err as Error)?.message ?? err).trim().replace(/^Error: /, "").replace(/^D1_ERROR: /, "").replace(/(: SQLITE_\w+)+$/, "").replace(/ at offset \d+$/, "");

/** One read-only SELECT/WITH statement, 200-row cap. D1 has no read-only
 * connection, so writes are refused before the query reaches it. */
export async function runSql(c: Container, inputs: In) {
  const query = String(get(inputs, "query", null) || "").trim().replace(/;+$/, "").trim();
  if (!query) return { error: "Empty query" };
  if (query.includes(";")) return { error: "Only a single statement is allowed" };
  const low = query.toLowerCase();
  if (!(low.startsWith("select") || low.startsWith("with"))) return { error: "Only SELECT queries are allowed (read-only)" };
  for (const table of SQL_BLOCKED_TABLES) if (pyRe(`\\b${table}\\b`).test(low)) return { error: `The ${table} table is not accessible` };
  let columns: string[];
  let values: unknown[][];
  try {
    if (WRITE_WORDS.test(query)) throw new Error("attempt to write a readonly database");
    [columns, ...values] = await c.db.d1.prepare(query).raw({ columnNames: true }) as [string[], ...unknown[][]];
  } catch (err) {
    return { error: `SQL error: ${sqliteMessage(err)}` };
  }
  const rows = values.slice(0, SQL_MAX_ROWS).map((v) => Object.fromEntries(columns.map((col, i) => [col, v[i]])));
  return { columns: columns ?? [], rows, row_count: rows.length, truncated: values.length > SQL_MAX_ROWS };
}
