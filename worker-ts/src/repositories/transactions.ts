/** Transactions and the spending/income aggregates computed in SQL.
 *
 * Spending everywhere means: amount < 0 in base currency (COALESCE(amount_base,
 * amount)), transfer categories excluded. Rows dated after today (scheduled
 * payments) never count as spent. */
import { addMonths, firstOfMonth, median, monthsBetween, sum } from "../dates";
import type { Db, Param } from "../db";

export interface CashFlowAverages {
  income: number;
  income_median: number;
  spending: number;
  months: number;
}

export class TransactionRepository {
  constructor(private readonly db: Db) {}

  /** Newest first, with the account name. */
  rows(filter: { accountId?: number | null; start?: string | null; end?: string | null; limit?: number } = {}) {
    const conditions: string[] = [];
    const params: Param[] = [];
    if (filter.accountId !== undefined && filter.accountId !== null) {
      conditions.push("t.account_id = ?");
      params.push(filter.accountId);
    }
    if (filter.start) {
      conditions.push("t.date >= ?");
      params.push(filter.start);
    }
    if (filter.end) {
      conditions.push("t.date <= ?");
      params.push(filter.end);
    }
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const tail = filter.limit !== undefined ? ` LIMIT ${Math.trunc(filter.limit)}` : "";
    return this.db.all(
      `SELECT t.id, t.date, t.value_date, t.description, t.reference,
              t.amount, t.amount_base, t.balance, t.notes, t.category,
              a.name AS account, a.id AS account_id
       FROM transactions t
       JOIN accounts a ON a.id = t.account_id
       ${where}
       ORDER BY t.date DESC, t.id DESC${tail}`, ...params);
  }

  async updateCategory(id: number, category: string | null): Promise<void> {
    await this.db.run("UPDATE transactions SET category = ? WHERE id = ?", category || null, id);
  }

  /** Income/spending averages over the last completed calendar months: base
   * currency, uncategorised rows and zero-activity months included, transfers
   * excluded. The current partial month never counts as a full one. */
  async cashFlowAverages(today: string, months = 6): Promise<CashFlowAverages> {
    if (months < 1) throw new RangeError("months must be positive");
    const end = firstOfMonth(today);
    let start = addMonths(end, -months);
    const first = await this.db.value<string>("SELECT MIN(date) FROM transactions");
    if (first) {
      const firstMonth = `${first.slice(0, 7)}-01`;
      if (firstMonth > start) start = firstMonth;
    }
    const rows = await this.db.all<{ month: string; income: number; spending: number }>(
      `SELECT substr(t.date, 1, 7) AS month,
              SUM(CASE WHEN COALESCE(t.amount_base,t.amount) > 0 THEN COALESCE(t.amount_base,t.amount) ELSE 0 END) AS income,
              SUM(CASE WHEN COALESCE(t.amount_base,t.amount) < 0 THEN -COALESCE(t.amount_base,t.amount) ELSE 0 END) AS spending
       FROM transactions t
       LEFT JOIN categories c ON c.name = t.category
       WHERE t.date >= ? AND t.date < ? AND COALESCE(c.is_transfer,0) = 0
       GROUP BY month`, start, end);
    const count = Math.max(0, monthsBetween(start, end));
    const income = new Map(rows.map((r) => [r.month, r.income]));
    const incomeValues = Array.from({ length: count }, (_, i) => income.get(addMonths(start, i).slice(0, 7)) ?? 0);
    return {
      income: count ? sum(incomeValues) / count : 0,
      income_median: count ? median(incomeValues) : 0,
      spending: count ? sum(rows.map((r) => r.spending)) / count : 0,
      months: count,
    };
  }
}
