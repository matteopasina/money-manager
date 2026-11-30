import { type Db, isConstraint } from "../db";
import { Conflict } from "../errors";

/** Reserved pseudo-category: a budget on ALL spending (uncategorised included). */
export const TOTAL_BUDGET = "__total__";

export interface Budget {
  id: number | null;
  category_name: string;
  monthly_amount: number;
  rollover: boolean;
  start_month: string;
  active: boolean;
}

interface BudgetRow extends Omit<Budget, "rollover" | "active"> {
  rollover: number;
  active: number;
}

export class BudgetRepository {
  constructor(private readonly db: Db) {}

  async all(): Promise<Budget[]> {
    return (await this.db.all<BudgetRow>("SELECT * FROM budgets ORDER BY category_name")).map((r) => ({
      id: r.id, category_name: r.category_name, monthly_amount: r.monthly_amount,
      rollover: Boolean(r.rollover), start_month: r.start_month, active: Boolean(r.active),
    }));
  }

  /** start_month is never updated: it anchors rollover accrual. A second
   * budget for a category raises Conflict. */
  async upsert(b: Budget): Promise<Budget> {
    try {
      if (b.id) {
        await this.db.run("UPDATE budgets SET category_name=?, monthly_amount=?, rollover=?, active=? WHERE id=?",
          b.category_name, b.monthly_amount, b.rollover ? 1 : 0, b.active ? 1 : 0, b.id);
        return b;
      }
      const r = await this.db.run(
        "INSERT INTO budgets (category_name, monthly_amount, rollover, start_month, active) VALUES (?, ?, ?, ?, ?)",
        b.category_name, b.monthly_amount, b.rollover ? 1 : 0, b.start_month, b.active ? 1 : 0);
      return { ...b, id: r.meta.last_row_id };
    } catch (err) {
      if (isConstraint(err)) throw new Conflict(`A budget for '${b.category_name}' already exists`);
      throw err;
    }
  }

  async delete(id: number): Promise<void> {
    await this.db.run("DELETE FROM budgets WHERE id = ?", id);
  }
}
