/** Monthly budgets: per-category spending caps with optional rollover (port of
 * backend/services/budgets.py). Carry is derived on read from start_month. */
import type { Container } from "../context";
import { InvalidInput, NotFound } from "../errors";
import { fsum, pyRound } from "../py";
import { type Budget, TOTAL_BUDGET } from "../repositories/budgets";
import { budgetStatus, shiftMonth } from "./budgetMath";

export const currentMonth = (c: Container): string => c.clock.today().slice(0, 7);

export async function categorySpend(c: Container, startMonth?: string | null, endMonth?: string | null, categories?: string[] | null) {
  return c.transactions.monthlySpendByCategory(c.clock.today(), await c.categories.transferNames(), startMonth, endMonth, categories);
}

export async function totalSpend(c: Container, startMonth?: string | null, endMonth?: string | null) {
  return c.transactions.monthlyTotalSpend(c.clock.today(), await c.categories.transferNames(), startMonth, endMonth);
}

export async function validateCategory(c: Container, name: string): Promise<void> {
  if (name === TOTAL_BUDGET) return;   // reserved "All spending" budget, not a real category
  const cat = (await c.categories.all()).find((x) => x.name === name);
  if (!cat) throw new NotFound(`Category '${name}' not found`);
  if (cat.is_income || cat.is_transfer) throw new InvalidInput("Cannot budget an income/transfer category — budgets are spending caps");
}

async function spendMaps(c: Container, budgets: Budget[], start: string, end: string) {
  const byCat = await categorySpend(c, start, end, budgets.filter((b) => b.category_name !== TOTAL_BUDGET).map((b) => b.category_name));
  const total = budgets.some((b) => b.category_name === TOTAL_BUDGET) ? await totalSpend(c, start, end) : new Map<string, number>();
  return { byCat, total };
}

const spendFor = (b: Budget, byCat: Map<string, Map<string, number>>, total: Map<string, number>) =>
  b.category_name === TOTAL_BUDGET ? total : byCat.get(b.category_name) ?? new Map<string, number>();

export function budgetRow(b: Budget, spend: Map<string, number>, colors: Map<string, string>, month: string) {
  const isTotal = b.category_name === TOTAL_BUDGET;
  return {
    id: b.id, category_name: b.category_name, monthly_amount: b.monthly_amount, rollover: b.rollover,
    start_month: b.start_month, active: b.active,
    category_color: isTotal ? null : colors.get(b.category_name) ?? null,
    orphaned: isTotal ? false : !colors.has(b.category_name),
    ...budgetStatus(b, spend, month),
  };
}

const colorsOf = async (c: Container) => new Map((await c.categories.all()).map((x) => [x.name, x.color]));

export async function overview(c: Container) {
  const month = currentMonth(c);
  const budgets = await c.budgets.all();
  const { byCat, total } = budgets.length
    ? await spendMaps(c, budgets, budgets.map((b) => b.start_month).reduce((a, b) => (b < a ? b : a)), month)
    : { byCat: new Map(), total: new Map() };
  const colors = await colorsOf(c);
  const rows = budgets.map((b) => budgetRow(b, spendFor(b, byCat, total), colors, month));
  // Per-category totals leave out the "All spending" budget: it overlaps every category.
  const active = rows.filter((r) => r.active && r.category_name !== TOTAL_BUDGET);
  const totals = {
    budgeted: pyRound(fsum(active.map((r) => r.monthly_amount)), 2),
    effective: pyRound(fsum(active.map((r) => r.effective)), 2),
    spent: pyRound(fsum(active.map((r) => r.spent)), 2),
    remaining: pyRound(fsum(active.map((r) => r.remaining)), 2),
  };
  const totalRow = rows.find((r) => r.category_name === TOTAL_BUDGET && r.active) ?? null;
  return { month, currency: await c.settings.baseCurrency(), budgets: rows, totals, total_budget: totalRow };
}

export async function create(c: Container, categoryName: string, monthlyAmount: number, rollover: boolean, active: boolean) {
  await validateCategory(c, categoryName);
  const month = currentMonth(c);
  const b = await c.budgets.upsert({ id: null, category_name: categoryName, monthly_amount: monthlyAmount, rollover, start_month: month, active });
  const spend = b.category_name === TOTAL_BUDGET
    ? await totalSpend(c, b.start_month, month)
    : (await categorySpend(c, b.start_month, month, [b.category_name])).get(b.category_name) ?? new Map<string, number>();
  return budgetRow(b, spend, await colorsOf(c), month);
}

export async function update(c: Container, id: number, categoryName: string, monthlyAmount: number, rollover: boolean, active: boolean) {
  const existing = (await c.budgets.all()).find((b) => b.id === id);
  if (!existing) throw new NotFound(`Budget ${id} not found`);
  if (categoryName !== existing.category_name) await validateCategory(c, categoryName);
  await c.budgets.upsert({ id, category_name: categoryName, monthly_amount: monthlyAmount, rollover, start_month: existing.start_month, active });
}

export async function history(c: Container, months: number) {
  const current = currentMonth(c);
  const keys = Array.from({ length: months }, (_, i) => shiftMonth(current, -(months - 1 - i)));
  const budgets = await c.budgets.all();
  const { byCat, total } = budgets.length
    ? await spendMaps(c, budgets, [keys[0], ...budgets.map((b) => b.start_month)].reduce((a, b) => (b < a ? b : a)), current)
    : { byCat: new Map(), total: new Map() };
  const series = budgets.map((b) => {
    const spend = spendFor(b, byCat, total);
    const budget: (number | null)[] = [];
    const effective: (number | null)[] = [];
    const spent: (number | null)[] = [];
    for (const m of keys) {
      if (m < b.start_month) {
        budget.push(null);
        effective.push(null);
        spent.push(null);
        continue;
      }
      const s = budgetStatus(b, spend, m);
      budget.push(b.monthly_amount);
      effective.push(s.effective);
      spent.push(s.spent);
    }
    return { id: b.id, category_name: b.category_name, active: b.active, rollover: b.rollover, budget, effective, spent };
  });
  return { months: keys, currency: await c.settings.baseCurrency(), series };
}

/** Average monthly spend per expense category over the last 6 full months. */
export async function suggestions(c: Container) {
  const current = currentMonth(c);
  const spend = await categorySpend(c, shiftMonth(current, -6), shiftMonth(current, -1));
  const out = [...spend.entries()].map(([cat, byMonth]) => ({
    category_name: cat, avg_monthly_spend: pyRound(fsum(byMonth.values()) / 6, 2), months_with_data: byMonth.size,
  }));
  out.sort((a, b) => b.avg_monthly_spend - a.avg_monthly_spend);
  return { window_months: 6, suggestions: out };
}
