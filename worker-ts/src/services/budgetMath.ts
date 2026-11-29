/** Shared month arithmetic and derived budget rollover (port of backend/budget_math.py). */
import { pyRound } from "../py";
import type { Budget } from "../repositories/budgets";

export function shiftMonth(month: string, offset: number): string {
  const total = Number(month.slice(0, 4)) * 12 + (Number(month.slice(5, 7)) - 1) + offset;
  const y = Math.floor(total / 12);
  const m = ((total % 12) + 12) % 12;
  return `${String(y).padStart(4, "0")}-${String(m + 1).padStart(2, "0")}`;
}

/** ['YYYY-MM', ...] from start up to but not including endExclusive. */
export function monthRange(start: string, endExclusive: string): string[] {
  const months: string[] = [];
  for (let m = start; m < endExclusive; m = shiftMonth(m, 1)) months.push(m);
  return months;
}

export interface BudgetStatus {
  spent: number;
  carry: number;
  effective: number;
  remaining: number;
  pct: number | null;
}

export function budgetStatus(b: Budget, spend: Map<string, number>, month: string): BudgetStatus {
  const spent = pyRound(spend.get(month) ?? 0, 2);
  let carry = 0;
  if (b.rollover) for (const m of monthRange(b.start_month, month)) carry += b.monthly_amount - (spend.get(m) ?? 0);
  carry = pyRound(carry, 2);
  const effective = pyRound(b.monthly_amount + carry, 2);
  const remaining = pyRound(effective - spent, 2);
  const pct = effective > 0 ? pyRound((spent / effective) * 100, 1) : null;
  return { spent, carry, effective, remaining, pct };
}
