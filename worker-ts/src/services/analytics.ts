/** Predictions and the goal calculator: per-account returns (Modified Dietz,
 * annualised), the net-worth trend forecast and the FIRE projection (port of
 * backend/services/analytics.py). */
import type { Container } from "../context";
import { addMonths } from "../dates";
import { NotEnoughData } from "../errors";
import { fsum, isoDays, pyRound } from "../py";
import type { FlowRow } from "../repositories/transactions";

const MIN_RETURN_DAYS = 365;
const CASH_ACCOUNT_TYPES = new Set(["liquid", "credit_card", "cash"]);
const INVESTMENT_TYPES = new Set(["stocks", "crypto", "pension"]);

export interface BalanceRow {
  id: number;
  date: string;
  amount_native: number;
  amount_base: number;
  account_id: number;
  account: string;
  currency: string;
  account_type: string;
}

const day = (v: string) => isoDays(v.slice(0, 10));
const flow = (t: FlowRow) => (t.amount_base === null ? t.amount : t.amount_base);
const byDate = <T extends { date: string }>(rows: T[]) => [...rows].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

/** Rows grouped by (account_id, account, account_type), keys sorted, rows by date. */
function byAccount(rows: BalanceRow[]): [[number, string, string], BalanceRow[]][] {
  const groups = new Map<string, { key: [number, string, string]; rows: BalanceRow[] }>();
  for (const r of rows) {
    const k = JSON.stringify([r.account_id, r.account, r.account_type]);
    if (!groups.has(k)) groups.set(k, { key: [r.account_id, r.account, r.account_type], rows: [] });
    groups.get(k)!.rows.push(r);
  }
  const cmp = (a: unknown, b: unknown) => (a! < b! ? -1 : a! > b! ? 1 : 0);
  return [...groups.values()].sort((a, b) => cmp(a.key[0], b.key[0]) || cmp(a.key[1], b.key[1]) || cmp(a.key[2], b.key[2]))
    .map((g) => [g.key, byDate(g.rows)]);
}

export function latestPerAccount(rows: BalanceRow[]): BalanceRow[] {
  const latest = new Map<number, BalanceRow>();
  for (const r of byDate(rows)) latest.set(r.account_id, r);
  return [...latest.entries()].sort((a, b) => a[0] - b[0]).map(([, r]) => r);
}

const desc = <T>(items: T[], key: (t: T) => number) => [...items].sort((a, b) => key(b) - key(a));

/** Per-account CAGR, aggregated by type, and a balance-weighted return. */
export async function accountReturnsData(c: Container, balances: BalanceRow[], transactions: FlowRow[]) {
  const today = c.clock.today();
  balances = balances.filter((b) => b.date <= today);
  const txByAccount = new Map<number, FlowRow[]>();
  for (const t of transactions) {
    const id = Math.trunc(t.account_id);
    if (!txByAccount.has(id)) txByAccount.set(id, []);
    txByAccount.get(id)!.push(t);
  }
  const transferCategories = await c.categories.transferNames();
  transferCategories.delete("Trade");
  const accounts: any[] = [];
  const excluded: any[] = [];
  for (const [[accountId, name, accountType], allSnaps] of byAccount(balances)) {
    const accTx = txByAccount.get(Math.trunc(accountId));
    if (!accTx) {
      excluded.push({ account: name, account_type: accountType, reason: "no_transactions" });
      continue;
    }
    const firstTx = accTx.map((t) => t.date.slice(0, 10)).reduce((a, b) => (b < a ? b : a));
    const snaps = allSnaps.filter((s) => s.date >= firstTx);
    if (snaps.length < 2 || day(snaps.at(-1)!.date) - day(snaps[0].date) < MIN_RETURN_DAYS) {
      excluded.push({ account: name, account_type: accountType, reason: "short_history" });
      continue;
    }
    const first = snaps[0];
    const last = snaps.at(-1)!;
    const start = day(first.date);
    const end = day(last.date);
    const days = end - start;
    if (first.amount_base <= 0) continue;
    let period = accTx.filter((t) => first.date.slice(0, 10) < t.date.slice(0, 10) && t.date.slice(0, 10) <= last.date.slice(0, 10));
    if (INVESTMENT_TYPES.has(accountType)) {
      // Trades, dividends, taxes and fees are internal; only funding and withdrawals are external flows.
      period = period.filter((t) => transferCategories.has(t.category ?? "\0") || (t.reference || "").toLowerCase() === "deposits/withdrawals");
    } else period = period.filter((t) => t.category !== "Trade" && t.category !== "Dividends");
    const netFlows = fsum(period.map(flow));
    const weightedFlows = fsum(period.map((t) => flow(t) * ((end - day(t.date)) / days)));
    const denominator = first.amount_base + weightedFlows;
    if (denominator <= 0) continue;
    const periodReturn = (last.amount_base - first.amount_base - netFlows) / denominator;
    if (periodReturn < -1) continue;
    const cagr = (1 + periodReturn) ** (1 / (days / 365.25)) - 1;
    accounts.push({
      account: name, account_type: accountType, current_balance: pyRound(last.amount_base, 2),
      annual_return_pct: pyRound(cagr * 100, 1), monthly_return_pct: pyRound(((1 + cagr) ** (1 / 12) - 1) * 100, 2),
      data_points: snaps.length, first_date: first.date.slice(0, 10), latest_date: last.date.slice(0, 10),
    });
  }
  const typeMap = new Map<string, { total_balance: number; weighted_return_sum: number }>();
  for (const a of accounts) {
    let t = typeMap.get(a.account_type);
    if (!t) typeMap.set(a.account_type, (t = { total_balance: 0, weighted_return_sum: 0 }));
    t.total_balance += a.current_balance;
    t.weighted_return_sum += a.annual_return_pct * a.current_balance;
  }
  const byType = desc([...typeMap.entries()].map(([t, v]) => ({
    account_type: t, total_balance: pyRound(v.total_balance, 2),
    annual_return_pct: v.total_balance > 0 ? pyRound(v.weighted_return_sum / v.total_balance, 1) : 0.0,
  })), (x) => x.total_balance);
  const total = fsum(accounts.map((a) => a.current_balance));
  const weighted = total > 0 ? fsum(accounts.map((a) => a.annual_return_pct * a.current_balance)) / total : 0.0;
  return { accounts: desc(accounts, (x) => x.current_balance), by_type: byType, weighted_annual_return_pct: pyRound(weighted, 1), excluded };
}

export async function accountReturns(c: Container) {
  const balances = await c.balances.rows() as unknown as BalanceRow[];
  if (!balances.length) throw new NotEnoughData("No balance data — add at least one snapshot on the Accounts page");
  const result = await accountReturnsData(c, balances, await c.transactions.flows());
  return { ...result, currency: await c.settings.baseCurrency() };
}

/** Least-squares line through (0, y0), (1, y1), ...: [slope, intercept]. */
export function linearFit(ys: number[]): [number, number] {
  const n = ys.length;
  const xMean = (n - 1) / 2;
  const yMean = fsum(ys) / n;
  const sxx = fsum(ys.map((_, x) => (x - xMean) ** 2));
  const slope = fsum(ys.map((y, x) => (x - xMean) * (y - yMean))) / sxx;
  return [slope, yMean - slope * xMean];
}

/** (first day of month, net worth): each account's latest balance in a month,
 * carried forward through months it was not updated, summed across accounts. */
export function monthlyNetWorth(rows: BalanceRow[]): [string, number][] {
  const last = new Map<string, number>();
  const monthSet = new Set<string>();
  const accountSet = new Set<number>();
  for (const r of byDate(rows)) {
    last.set(`${r.date.slice(0, 7)}|${r.account_id}`, r.amount_base);
    monthSet.add(r.date.slice(0, 7));
    accountSet.add(r.account_id);
  }
  const months = [...monthSet].sort();
  const accounts = [...accountSet].sort((a, b) => a - b);
  const current = new Map(accounts.map((a) => [a, 0]));
  const out: [string, number][] = [];
  for (let month = `${months[0]}-01`; month.slice(0, 7) <= months.at(-1)!; month = addMonths(month, 1)) {
    const key = month.slice(0, 7);
    for (const a of accounts) if (last.has(`${key}|${a}`)) current.set(a, last.get(`${key}|${a}`)!);
    out.push([month, fsum(accounts.map((a) => current.get(a)!))]);
  }
  return out;
}

export async function forecast(c: Container, monthsAhead: number) {
  const balances = await c.balances.rows() as unknown as BalanceRow[];
  if (balances.length < 2) throw new NotEnoughData("Not enough balance data for forecasting (need at least 2 monthly snapshots)");
  const today = c.clock.today();
  const rows = balances.filter((r) => r.date <= today);
  if (new Set(rows.map((r) => r.date.slice(0, 7))).size < 2) throw new NotEnoughData("Forecasting needs snapshots in at least two different months");
  const monthly = monthlyNetWorth(rows);
  const [slope, intercept] = linearFit(monthly.map(([, a]) => a));
  const n = monthly.length;
  return {
    historical: monthly.map(([d, amount]) => ({ date: d, amount: pyRound(amount, 2) })),
    forecast: Array.from({ length: monthsAhead }, (_, i) => ({ date: addMonths(monthly.at(-1)![0], i + 1), amount: pyRound(slope * (n + i) + intercept, 2) })),
    monthly_growth: pyRound(slope, 2),
    currency: await c.settings.baseCurrency(),
  };
}

// ── FIRE / goal calculator: everything in today's money (real rates). ──

export const realMonthlyRate = (nominalPct: number, inflationPct: number) =>
  ((1 + ((1 + nominalPct / 100) / (1 + inflationPct / 100) - 1)) ** (1 / 12)) - 1;

/** Monthly savings from every visible source, in base currency. */
async function estimateMonthlySavings(c: Container, balances: BalanceRow[], transactions: FlowRow[], investedPct: number, cashPct: number) {
  const today = c.clock.today();
  const averages = await c.transactions.cashFlowAverages(today, 12);
  const months = averages.months;
  const windowEnd = `${today.slice(0, 7)}-01`;
  const windowStart = addMonths(windowEnd, -months);
  const tracked = new Set(transactions.map((t) => Math.trunc(t.account_id)));
  const inWindow = transactions.filter((t) => windowStart <= t.date && t.date < windowEnd);
  const transferNames = await c.categories.transferNames();
  transferNames.delete("Trade");
  const dividends = fsum(inWindow.filter((t) => t.category === "Dividends").map(flow));
  const transfers = fsum(inWindow.filter((t) => transferNames.has(t.category ?? "\0")).map(flow));
  const fromTransactions = months ? averages.income - averages.spending - dividends / months : 0.0;
  const toUntracked = months ? transfers / months : 0.0;
  const cutoff = addMonths(today, -12);
  const untracked = [];
  for (const [[accountId, name, accountType], snaps] of byAccount(balances)) {
    if (tracked.has(Math.trunc(accountId))) continue;
    const latest = snaps.at(-1)!;
    if (latest.date < cutoff) continue;   // stale: nothing observed in the last year
    const prior = snaps.filter((s) => s.date <= cutoff);
    const start = prior.length ? prior.at(-1)! : snaps[0];
    const days = day(latest.date) - day(start.date);
    if (days < 60) continue;
    const rate = CASH_ACCOUNT_TYPES.has(accountType) ? cashPct : investedPct;
    const expected = start.amount_base * (1 + rate / 100) ** (days / 365.25);
    untracked.push({ account: name, account_type: accountType, monthly: pyRound((latest.amount_base - expected) / (days / 30.4375), 2),
      since: start.date.slice(0, 10) });
  }
  const total = fromTransactions + toUntracked + fsum(untracked.map((u) => u.monthly));
  return { total: Math.max(0.0, total), from_transactions: pyRound(fromTransactions, 2), to_untracked_accounts: pyRound(toUntracked, 2),
    untracked_accounts: desc(untracked, (u) => Math.abs(u.monthly)), months };
}

export interface FireParams {
  target_amount: number;
  annual_return_pct: number;
  cash_return_pct: number;
  inflation_pct: number;
  monthly_contribution: number | null;
  withdrawal_rate_pct: number;
  monthly_expenses: number | null;
}

export async function fireProjection(c: Container, p: FireParams) {
  const all = await c.balances.rows() as unknown as BalanceRow[];
  if (!all.length) throw new NotEnoughData("No balance data — add at least one snapshot on the Accounts page");
  const today = c.clock.today();
  const balances = all.filter((r) => r.date <= today);
  if (!balances.length) throw new NotEnoughData("No balance snapshots on or before today");
  const latest = latestPerAccount(balances);
  const startCash = fsum(latest.filter((r) => CASH_ACCOUNT_TYPES.has(r.account_type)).map((r) => r.amount_base));
  const startInvestedRaw = fsum(latest.filter((r) => !CASH_ACCOUNT_TYPES.has(r.account_type)).map((r) => r.amount_base));
  const currentNw = startCash + startInvestedRaw;
  const transactions = await c.transactions.flows();
  const savings = await estimateMonthlySavings(c, balances, transactions, p.annual_return_pct, p.cash_return_pct);
  const contrib = p.monthly_contribution === null ? savings.total : p.monthly_contribution;
  const rInvested = realMonthlyRate(p.annual_return_pct, p.inflation_pct);
  const rCash = realMonthlyRate(p.cash_return_pct, p.inflation_pct);
  let invested = startInvestedRaw;
  let cash = startCash;
  const projection = [];
  let targetMonth: number | null = currentNw >= p.target_amount ? 0 : null;
  for (let i = 0; i < 600; i++) {
    invested = invested * (1 + rInvested) + contrib;
    cash = cash * (1 + rCash);
    const balance = invested + cash;
    projection.push({ date: addMonths(today, i + 1), amount: pyRound(balance, 2) });
    if (targetMonth === null && balance >= p.target_amount) targetMonth = i + 1;
  }
  const averages = await c.transactions.cashFlowAverages(today, 12);
  const detectedExpenses = averages.spending;
  const monthlyExpenses = p.monthly_expenses !== null ? p.monthly_expenses : detectedExpenses;
  const cagr = await accountReturnsData(c, balances, transactions);
  const startInvested = currentNw - startCash;
  const toAnnual = (m: number) => ((1 + m) ** 12 - 1) * 100;
  const blended = currentNw > 0 && startInvested >= 0 && startCash >= 0
    ? (startInvested * toAnnual(rInvested) + startCash * toAnnual(rCash)) / currentNw : toAnnual(rInvested);
  return {
    current_nw: pyRound(currentNw, 2), invested: pyRound(startInvested, 2), cash: pyRound(startCash, 2),
    monthly_contribution: pyRound(contrib, 2), monthly_expenses: pyRound(monthlyExpenses, 2),
    fire_number: pyRound((monthlyExpenses * 12) / (p.withdrawal_rate_pct / 100), 2),
    target_amount: p.target_amount, months_to_target: targetMonth,
    years_to_target: targetMonth !== null ? pyRound(targetMonth / 12, 1) : null,
    real_return_pct: pyRound(toAnnual(rInvested), 2), real_cash_return_pct: pyRound(toAnnual(rCash), 2),
    blended_real_return_pct: pyRound(blended, 2),
    projection: projection.slice(0, Math.min(600, Math.max(240, (targetMonth || 0) + 12))),
    currency: await c.settings.baseCurrency(),
    detected_income: pyRound(averages.income, 2), detected_expenses: pyRound(detectedExpenses, 2), detected_savings: savings,
    detected_return_pct: cagr.accounts.length ? cagr.weighted_annual_return_pct : null,
    detected_return_excluded: cagr.excluded,
  };
}
