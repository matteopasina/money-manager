/** Transactions and the spending/income aggregates computed in SQL.
 *
 * Spending everywhere means: amount < 0 in base currency (COALESCE(amount_base,
 * amount)), transfer categories excluded. Rows dated after today (scheduled
 * payments) never count as spent. */
import { addMonths, firstOfMonth, median, monthsBetween, sum } from "../dates";
import { type Db, type Param, placeholders } from "../db";

const INSERT = `INSERT OR IGNORE INTO transactions
             (account_id, date, value_date, description, reference,
              amount, amount_base, balance, notes, category)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

export interface NewTransaction {
  account_id: number;
  date: string;
  description: string;
  amount: number;
  value_date?: string | null;
  reference?: string | null;
  amount_base?: number | null;
  balance?: number | null;
  notes?: string | null;
  category?: string | null;
}

export interface TextRow {
  id: number;
  date: string;
  description: string;
  reference: string | null;
  amount: number;
  category: string | null;
}

export interface FlowRow {
  account_id: number;
  date: string;
  amount: number;
  amount_base: number | null;
  category: string | null;
  reference: string | null;
}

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

  /** account_id, date, amount, amount_base, category, reference of every
   * transaction, newest first: the lean rows return and savings maths need. */
  flows(): Promise<FlowRow[]> {
    return this.db.all<FlowRow>("SELECT account_id, date, amount, amount_base, category, reference "
      + "FROM transactions ORDER BY date DESC, id DESC");
  }

  /** What the fallback dashboard insights read, computed in SQL. */
  async dashboardFigures(today: string, recentFrom: string, month: string, excluded: Set<string>) {
    const base = "COALESCE(amount_base, amount)";
    const names = [...excluded].sort();
    const notTransfer = excluded.size ? `COALESCE(category, '') NOT IN (${placeholders(excluded.size)})` : "1=1";
    const recent = await this.db.all<{ category: string; spend: number }>(
      `SELECT COALESCE(category, 'Uncategorized') AS category, -SUM(${base}) AS spend FROM transactions
       WHERE date <= ? AND substr(date, 1, 10) >= ? AND ${base} < 0 AND ${notTransfer}
       GROUP BY 1 ORDER BY 1`, today, recentFrom, ...names);
    const uncategorized = await this.db.value<number>(
      "SELECT COUNT(*) FROM transactions WHERE date <= ? AND (category IS NULL OR category IN ('', 'Other'))", today);
    const current = (await this.db.raw<[number | null, number | null]>(
      `SELECT SUM(CASE WHEN ${base} > 0 THEN ${base} ELSE 0 END), SUM(CASE WHEN ${base} < 0 THEN -${base} ELSE 0 END)
       FROM transactions WHERE date <= ? AND substr(date, 1, 7) = ? AND ${notTransfer}`, today, month, ...names))[0];
    const any = await this.db.value("SELECT 1 FROM transactions WHERE date <= ? LIMIT 1", today);
    return {
      any: any !== null, recent_spend: recent.map((r) => [r.category, r.spend] as [string, number]),
      uncategorized: uncategorized ?? 0, income: Number(current[0] ?? 0), spending: Number(current[1] ?? 0),
    };
  }

  get(id: number) {
    return this.db.first<{ id: number; date: string; description: string; amount: number; category: string | null }>(
      "SELECT id, date, description, amount, category FROM transactions WHERE id = ?", id);
  }

  /** Idempotent import: rows already present (same account, date, description,
   * amount) are skipped. Returns [inserted, skipped]. */
  async insert(rows: NewTransaction[]): Promise<[number, number]> {
    if (!rows.length) return [0, 0];
    const inserted = await this.db.executeMany(INSERT, rows.map((r) => [
      r.account_id, r.date, r.value_date ?? null, r.description, r.reference ?? null,
      r.amount, r.amount_base ?? null, r.balance ?? null, r.notes ?? null, r.category ?? null]));
    return [inserted, rows.length - inserted];
  }

  /** [[category, id], ...] in one batch. */
  async setCategories(updates: [string, number][]): Promise<void> {
    await this.db.executeMany("UPDATE transactions SET category = ? WHERE id = ?", updates);
  }

  /** id, date, description, reference, amount, category, newest first (rule matching). */
  texts(): Promise<TextRow[]> {
    return this.db.all<TextRow>("SELECT id, date, description, reference, amount, category FROM transactions ORDER BY date DESC, id DESC");
  }

  /** {category: {'YYYY-MM': spent}} as positive floats; months without
   * spending are absent. Uncategorised rows are left out. */
  async monthlySpendByCategory(until: string, excluded: Set<string>, startMonth?: string | null, endMonth?: string | null,
                               categories?: string[] | null): Promise<Map<string, Map<string, number>>> {
    const conditions = ["COALESCE(amount_base, amount) < 0", "category IS NOT NULL", "date <= ?"];
    const params: Param[] = [until];
    if (excluded.size) {
      conditions.push(`category NOT IN (${placeholders(excluded.size)})`);
      params.push(...excluded);
    }
    if (categories !== undefined && categories !== null) {
      if (!categories.length) return new Map();
      conditions.push(`category IN (${placeholders(categories.length)})`);
      params.push(...categories);
    }
    if (startMonth) {
      conditions.push("substr(date, 1, 7) >= ?");
      params.push(startMonth);
    }
    if (endMonth) {
      conditions.push("substr(date, 1, 7) <= ?");
      params.push(endMonth);
    }
    const rows = await this.db.all<{ category: string; month: string; spent: number }>(
      `SELECT category, substr(date, 1, 7) AS month, -SUM(COALESCE(amount_base, amount)) AS spent
       FROM transactions WHERE ${conditions.join(" AND ")} GROUP BY category, month`, ...params);
    const out = new Map<string, Map<string, number>>();
    for (const r of rows) {
      if (!out.has(r.category)) out.set(r.category, new Map());
      out.get(r.category)!.set(r.month, r.spent);
    }
    return out;
  }

  /** {'YYYY-MM': spent} across ALL spending: uncategorised rows count too,
   * since a total cap must catch every negative non-transfer amount. */
  async monthlyTotalSpend(until: string, excluded: Set<string>, startMonth?: string | null, endMonth?: string | null): Promise<Map<string, number>> {
    const conditions = ["COALESCE(amount_base, amount) < 0", "date <= ?"];
    const params: Param[] = [until];
    if (excluded.size) {
      conditions.push(`(category IS NULL OR category NOT IN (${placeholders(excluded.size)}))`);
      params.push(...excluded);
    }
    if (startMonth) {
      conditions.push("substr(date, 1, 7) >= ?");
      params.push(startMonth);
    }
    if (endMonth) {
      conditions.push("substr(date, 1, 7) <= ?");
      params.push(endMonth);
    }
    const rows = await this.db.all<{ month: string; spent: number }>(
      `SELECT substr(date, 1, 7) AS month, -SUM(COALESCE(amount_base, amount)) AS spent
       FROM transactions WHERE ${conditions.join(" AND ")} GROUP BY month`, ...params);
    return new Map(rows.map((r) => [r.month, r.spent]));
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
