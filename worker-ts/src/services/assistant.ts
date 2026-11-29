/** Deterministic finance assistant analyses (port of backend/services/assistant.py):
 * auditable facts, evidence rows and suggested actions the UI or LLM can explain. */
import { matchingCategory } from "../categoriser";
import type { Container } from "../context";
import { fixed, fsum, pyDumps, pyRe, pyRound } from "../py";
import { TOTAL_BUDGET } from "../repositories/budgets";
import * as finance from "../tools/finance";
import { type BalanceRow, latestPerAccount } from "./analytics";
import { budgetStatus, shiftMonth } from "./budgetMath";
import { categorySpend } from "./budgets";

type Tx = Record<string, any>;
const isUncategorized = (v: unknown) => v === null || v === undefined || v === "" || v === "Other";
const baseAmount = (r: Tx): number => (r.amount_base === null ? r.amount : r.amount_base);
const STOP = new Set(["pos", "card", "payment", "online", "sepa", "transfer"]);
const DIGITS = pyRe("\\b\\d{2,}\\b", "g");
const NOT_WORD = /[^a-z0-9à-ÿ]+/giu;

function merchantKey(description: string): string {
  const text = description.toLowerCase().replace(DIGITS, " ").replace(NOT_WORD, " ");
  const words = text.split(/\s+/).filter((w) => w && [...w].length > 2 && !STOP.has(w));
  return words.slice(0, 4).join(" ") || [...description.toLowerCase().trim()].slice(0, 40).join("");
}

const EVIDENCE = ["id", "date", "description", "amount", "amount_base", "category", "account", "account_id"];
const evidenceRow = (r: Tx) => Object.fromEntries(EVIDENCE.map((k) => [k, r[k]]));
const norm = (s: unknown) => String(s).toLowerCase().trim();

/** Merchants (exact description) always filed under one category. */
function historicalCategories(tx: Tx[]): Map<string, string> {
  const counts = new Map<string, Set<string>>();
  for (const r of tx) {
    if (isUncategorized(r.category)) continue;
    const k = norm(r.description);
    if (!counts.has(k)) counts.set(k, new Set());
    counts.get(k)!.add(String(r.category));
  }
  return new Map([...counts].filter(([, cats]) => cats.size === 1).map(([m, cats]) => [m, [...cats][0]]));
}

const OPERATION_LABEL = pyRe("\\b(bonifico|transferencia|transfer|top.up|giroconto|ordenes|pagos|cobros)\\b", "i");
/** Bank labels identify an operation type, not the recipient or its purpose. */
const specificDescription = (d: string) => Boolean(d.trim()) && !d.includes("//") && !OPERATION_LABEL.test(d);

export async function findUncategorizedTransactions(c: Container, limit = 80) {
  const currency = await c.settings.baseCurrency();
  const tx = await c.transactions.rows() as Tx[];
  if (!tx.length) return { currency, total: 0, sampled: 0, groups: [] as any[] };
  const unknown = tx.filter((r) => isUncategorized(r.category));
  const rows = unknown.slice(0, Math.max(0, limit));
  const byKey = new Map<string, Tx[]>();
  for (const r of rows) {
    const k = merchantKey(String(r.description));
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k)!.push(r);
  }
  const history = historicalCategories(tx);
  const rules = await c.categories.rules();
  const groups = [];
  for (const [merchant, groupRows] of byKey) {
    const total = pyRound(fsum(groupRows.filter((r) => baseAmount(r) < 0).map((r) => Math.abs(baseAmount(r)))), 2);
    const sample = String(groupRows[0].description);
    const candidates = new Set(groupRows.map((r) => matchingCategory(String(r.description), String(r.reference || ""), rules)
      || (specificDescription(String(r.description)) ? history.get(norm(r.description)) ?? null : null)));
    const suggested = candidates.size === 1 ? [...candidates][0] : null;
    const descriptions = new Set(groupRows.map((r) => norm(r.description)));
    const keyword = sample.toLowerCase().trim();
    const actions = [];
    if (suggested && descriptions.size === 1 && specificDescription(sample)) {
      actions.push({ type: "create_keyword_rule", label: `Crea regola: ${merchant} → ${suggested}`,
        payload: { keyword, category_name: suggested, match_field: "description", priority: 0 } });
    }
    groups.push({ merchant, count: groupRows.length, total_spend: total, suggested_category: suggested,
      evidence: groupRows.slice(0, 6).map(evidenceRow), actions });
  }
  groups.sort((a, b) => b.count - a.count || b.total_spend - a.total_spend);
  return { currency, total: unknown.length, sampled: rows.length, groups };
}

export async function suggestKeywordRules(c: Container, limit = 12) {
  const cleanup = await findUncategorizedTransactions(c, 200);
  const suggestions = [];
  for (const g of cleanup.groups) {
    if (!g.suggested_category || !g.actions.length) continue;
    suggestions.push({ keyword: g.actions[0].payload.keyword, category_name: g.suggested_category, match_field: "description", priority: 0,
      evidence_count: g.count, evidence: g.evidence, action: g.actions[0] });
    if (suggestions.length >= limit) break;
  }
  return { currency: cleanup.currency, suggestions };
}

const MONTHS_IT = ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio", "agosto", "settembre", "ottobre", "novembre", "dicembre"];

/** '2026-10' → 'ottobre 2026'. */
function monthIt(month: string): string {
  const parts = month.split("-");
  const n = Number(parts[1]);
  return parts.length === 2 && /^[-+]?\d+$/.test(parts[1].trim()) && n >= 1 && n <= 12 ? `${MONTHS_IT[n - 1]} ${parts[0]}` : month;
}

export async function budgetRiskReport(c: Container, month: string | null = null) {
  month = month || c.clock.today().slice(0, 7);
  const currency = await c.settings.baseCurrency();
  const budgets = (await c.budgets.all()).filter((b) => b.active && b.category_name !== TOTAL_BUDGET);
  const start = budgets.length ? budgets.map((b) => b.start_month).reduce((a, b) => (b < a ? b : a)) : month;
  const spend = await categorySpend(c, start, month, budgets.map((b) => b.category_name));
  const risks = [];
  for (const b of budgets) {
    const s = budgetStatus(b, spend.get(b.category_name) ?? new Map(), month);
    if (s.pct !== null && s.pct >= 70) {
      risks.push({ category_name: b.category_name, spent: s.spent, monthly_amount: s.effective, remaining: s.remaining, pct: s.pct,
        severity: s.pct >= 100 ? "over" : s.pct >= 85 ? "high" : "watch",
        action: { type: "review_budget", label: `Rivedi i movimenti ${b.category_name}`, payload: { category_name: b.category_name, month } } });
    }
  }
  risks.sort((a, b) => b.pct - a.pct);
  return { month, currency, risks };
}

async function latestTransactionMonth(c: Container): Promise<string> {
  const today = c.clock.today();
  const latest = await c.db.value<string>("SELECT MAX(substr(date, 1, 7)) FROM transactions WHERE date <= ?", today);
  return latest ?? today.slice(0, 7);
}

/** f"{x:,.0f}". */
export const commas0 = (x: number): string => {
  const s = fixed(x, 0);
  const neg = s.startsWith("-");
  const digits = neg ? s.slice(1) : s;
  return (neg ? "-" : "") + digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
};

export async function monthlyReview(c: Container, month: string | null = null) {
  month = month || await latestTransactionMonth(c);
  const prev = shiftMonth(month, -1);
  const currency = await c.settings.baseCurrency();
  const excluded = await c.categories.transferNames();
  const rows = await c.transactions.rows({ start: `${prev}-01`, end: c.clock.today() }) as Tx[];
  const txMonth = (r: Tx) => String(r.date).slice(0, 7);
  const spendFor = (m: string) => rows.filter((r) => txMonth(r) === m && baseAmount(r) < 0 && !excluded.has(r.category));
  const incomeFor = (m: string) => rows.filter((r) => txMonth(r) === m && baseAmount(r) > 0 && !excluded.has(r.category));
  const cur = spendFor(month);
  const before = spendFor(prev);
  const income = pyRound(fsum(incomeFor(month).map(baseAmount)), 2);
  const spending = pyRound(fsum(cur.map((r) => -baseAmount(r))), 2);
  const prevSpending = pyRound(fsum(before.map((r) => -baseAmount(r))), 2);
  const net = pyRound(income - spending, 2);
  const savingsRate = income > 0 ? pyRound((net / income) * 100, 1) : null;
  const byCat = new Map<string, number>();
  const prevByCat = new Map<string, number>();
  for (const r of cur) byCat.set(r.category || "Uncategorized", (byCat.get(r.category || "Uncategorized") ?? 0) + -baseAmount(r));
  for (const r of before) prevByCat.set(r.category || "Uncategorized", (prevByCat.get(r.category || "Uncategorized") ?? 0) + -baseAmount(r));
  const topCategories = [...byCat].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([category, v]) => ({ category, spent: pyRound(v, 2) }));
  const delta = (k: string) => (byCat.get(k) ?? 0) - (prevByCat.get(k) ?? 0);
  // Ties are ordered by name (Python iterated a set here, so its tie order was arbitrary).
  const categoryChanges = [...new Set([...byCat.keys(), ...prevByCat.keys()])].sort((a, b) => delta(b) - delta(a) || (a < b ? -1 : 1))
    .map((k) => ({ category: k, current: pyRound(byCat.get(k) ?? 0, 2), previous: pyRound(prevByCat.get(k) ?? 0, 2), change: pyRound(delta(k), 2) }))
    .slice(0, 5);
  const cleanup = await findUncategorizedTransactions(c, 50);
  const budgetRisks = await budgetRiskReport(c, month);
  const sections = [];
  if (topCategories.length) {
    sections.push({ title: "Dove spendi di più", body: `${topCategories[0].category} è la categoria più grande del mese.`, severity: "info",
      evidence: topCategories, actions: [{ type: "drilldown_category", label: `Mostra i movimenti ${topCategories[0].category}`,
        payload: { category_name: topCategories[0].category, month } }] });
  }
  if (categoryChanges.length && categoryChanges[0].change > 0) {
    sections.push({ title: "Spesa in aumento",
      body: `${categoryChanges[0].category} è salita di ${commas0(categoryChanges[0].change)} ${currency} rispetto a ${monthIt(prev)}.`,
      severity: categoryChanges[0].change > 200 ? "warning" : "info", evidence: categoryChanges.slice(0, 3), actions: [] });
  }
  if (budgetRisks.risks.length) {
    sections.push({ title: "Budget sotto pressione",
      body: budgetRisks.risks.length === 1 ? "1 budget richiede attenzione." : `${budgetRisks.risks.length} budget richiedono attenzione.`,
      severity: "warning", evidence: budgetRisks.risks.slice(0, 3), actions: budgetRisks.risks.slice(0, 3).map((r) => r.action) });
  }
  if (cleanup.total) {
    sections.push({ title: "Da riordinare", body: `${cleanup.total} movimenti sono senza categoria o in Other.`,
      severity: cleanup.total >= 10 ? "warning" : "info", evidence: cleanup.groups.slice(0, 3),
      actions: cleanup.groups.slice(0, 3).flatMap((g) => g.actions.slice(0, 1)) });
  }
  return {
    period: month, currency,
    summary: { income, spending, previous_spending: prevSpending, net_cash_flow: net, savings_rate: savingsRate },
    top_categories: topCategories, category_changes: categoryChanges, budget_risks: budgetRisks.risks,
    cleanup: { total: cleanup.total, groups: cleanup.groups.slice(0, 5) }, sections,
    guardrail: "Analisi a scopo informativo, non è una consulenza sugli investimenti.",
  };
}

// ── Dashboard insights ──

export interface Insight {
  title: string;
  body: string;
  severity: "info" | "good" | "warning";
  action_label: string | null;
  action_prompt: string | null;
}

/** Validates an LLM insight like the pydantic model did; throws when invalid. */
function insight(item: unknown): Insight {
  const i = item as Record<string, unknown>;
  if (!i || typeof i !== "object" || typeof i.title !== "string" || typeof i.body !== "string") throw new Error("invalid insight");
  const severity = i.severity ?? "info";
  if (!["info", "good", "warning"].includes(severity as string)) throw new Error("invalid severity");
  for (const k of ["action_label", "action_prompt"]) if (i[k] !== undefined && i[k] !== null && typeof i[k] !== "string") throw new Error("invalid");
  return { title: i.title, body: i.body, severity: severity as Insight["severity"], action_label: (i.action_label as string) ?? null,
    action_prompt: (i.action_prompt as string) ?? null };
}

// The frontend's Intl.NumberFormat('en-GB', {style: 'currency'}) for common currencies.
const SYMBOLS: Record<string, string> = { EUR: "€", USD: "$", GBP: "£", JPY: "¥" };
const money = (v: number, currency: string) => `${v < 0 ? "-" : ""}${SYMBOLS[currency] ?? `${currency} `}${commas0(Math.abs(v))}`;

export async function fallbackInsights(c: Container): Promise<Insight[]> {
  const currency = await c.settings.baseCurrency();
  const out: Insight[] = [];
  const today = c.clock.today();
  const balances = (await c.balances.rows() as unknown as BalanceRow[]).filter((r) => r.date <= today);
  if (balances.length) {
    const latest = latestPerAccount(balances);
    const total = fsum(latest.map((r) => r.amount_base));
    const liquid = fsum(latest.filter((r) => r.account_type === "liquid").map((r) => r.amount_base));
    const pct = total ? (liquid / total) * 100 : 0;
    out.push({ title: pct >= 15 ? "Cash buffer looks healthy" : "Cash buffer is relatively thin",
      body: `Liquid accounts hold ${money(liquid, currency)}, about ${fixed(pct, 0)}% of your latest net worth.`,
      severity: pct >= 15 ? "good" : "warning", action_label: "Ask about liquidity",
      action_prompt: "Review my cash buffer and explain whether my liquid allocation looks reasonable." });
  }
  // The last 90 days, counted from now: a day qualifies when its midnight is after now - 90 days.
  const local = c.clock.localNowIso();
  const startDay = new Date(Date.parse(`${local.slice(0, 10)}T00:00:00Z`) - 90 * 86400_000);
  const atMidnight = /T00:00:00(\.0+)?$/.test(local);
  const firstDay = new Date(startDay.getTime() + (atMidnight ? 0 : 86400_000)).toISOString().slice(0, 10);
  const figures = await c.transactions.dashboardFigures(today, firstDay, today.slice(0, 7), await c.categories.transferNames());
  if (figures.any) {
    if (figures.recent_spend.length) {
      const [topKey, topValue] = [...figures.recent_spend].sort((a, b) => b[1] - a[1])[0];
      const cat = String(topKey || "Uncategorized");
      out.push({ title: `${cat} leads recent spending`, body: `Over the last 90 days, ${cat} accounts for ${money(topValue, currency)} of spending.`,
        severity: "info", action_label: "Drill into spending", action_prompt: `Show me what drove ${cat} spending over the last 90 days.` });
    }
    if (figures.uncategorized >= 5) {
      out.push({ title: "Categorization needs a pass",
        body: `${figures.uncategorized} transactions are uncategorized or marked Other. Cleaning them up will improve budgets and cash-flow analysis.`,
        severity: "warning", action_label: "Plan cleanup", action_prompt: "Find my uncategorized and Other transactions and suggest how to categorize them." });
    }
    const { income, spending } = figures;
    if (income > 0) {
      const rate = ((income - spending) / income) * 100;
      out.push({ title: rate >= 0 ? "This month is cash-flow positive" : "This month is running negative",
        body: `Month-to-date income is ${money(income, currency)} and spending is ${money(spending, currency)}, a ${fixed(rate, 0)}% savings rate.`,
        severity: rate >= 20 ? "good" : rate < 0 ? "warning" : "info", action_label: "Explain cash flow",
        action_prompt: "Explain this month's cash flow and the biggest levers I can adjust." });
    }
  }
  const risky = (await budgetRiskReport(c)).risks.filter((r) => r.pct >= 80);
  if (risky.length) {
    const risk = risky.reduce((best, r) => (r.pct > best.pct ? r : best));
    out.push({ title: `${risk.category_name} budget is heating up`,
      body: `${risk.category_name} is at ${money(risk.spent, currency)} of ${money(risk.monthly_amount, currency)} for the month.`,
      severity: "warning", action_label: "Review budget", action_prompt: `Review my ${risk.category_name} budget and show the transactions behind it.` });
  }
  return out.slice(0, 5);
}

export async function aiInsights(c: Container, fallback: Insight[]): Promise<Insight[] | null> {
  const model = await c.settings.get("llm_model", "");
  const apiKey = await c.settings.get("llm_api_key", "");
  if (!model) return null;
  try {
    const context = {
      net_worth: await finance.getNetWorthSummary(c, {}),
      balances: await finance.getAccountBalances(c, {}),
      spending: await finance.getSpendingByCategory(c, { months: 3 }),
      cash_flow: await finance.getMonthlyCashFlow(c, { months: 4 }),
      trend: await finance.getNetWorthTrend(c, { months: 6 }),
      fallback_insights: fallback,
    };
    const messages = [
      { role: "system", content: "You are a concise personal finance helper. Return only JSON with an 'insights' array. "
        + "Create 3-5 practical insights from the provided finance data. Each insight needs title, body, "
        + "severity ('info', 'good', or 'warning'), action_label, and action_prompt. Do not invent numbers. "
        + "Format every amount as a currency symbol immediately before the number with thousands "
        + "separators and no decimals, e.g. €181,622 or $4,887 — never 'EUR 181,622.00' or 'EUR 181622'." },
      { role: "user", content: pyDumps(context) },
    ];
    const kwargs: Record<string, unknown> = { model, messages, response_format: { type: "json_object" } };
    if (apiKey) kwargs.api_key = apiKey;
    const response = await c.llm.complete(kwargs);
    const data = JSON.parse(response.choices[0].message.content || "{}");
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    return ((data.insights ?? []) as unknown[]).map(insight).slice(0, 5);
  } catch {
    return null;
  }
}
