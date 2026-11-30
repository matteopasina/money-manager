import type { Db, Param } from "../db";


const UPSERT = `INSERT INTO balances (account_id, date, amount_native, amount_base)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(account_id, date) DO UPDATE
                 SET amount_native = excluded.amount_native,
                     amount_base   = excluded.amount_base`;

export type BalanceRow = [accountId: number, date: string, amountNative: number, amountBase: number];

export class BalanceRepository {
  constructor(private readonly db: Db) {}

  /** Every snapshot with its account, oldest first. */
  rows() {
    return this.db.all(
      `SELECT b.id, b.date, b.amount_native, b.amount_base,
              a.id AS account_id, a.name AS account, a.currency, a.account_type
       FROM balances b
       JOIN accounts a ON a.id = b.account_id
       ORDER BY b.date`);
  }

  /** One snapshot per account and day; a second write for the day replaces it. */
  upsert(rows: BalanceRow[]): Promise<number> {
    return rows.length ? this.db.executeMany(UPSERT, rows) : Promise.resolve(0);
  }

  /** The upsert as a batch group, to write it atomically with others. */
  static upsertGroup(rows: BalanceRow[]): [string, Param[][]] {
    return [UPSERT, rows];
  }

  async update(id: number, amountNative: number, amountBase: number): Promise<void> {
    await this.db.run("UPDATE balances SET amount_native = ?, amount_base = ? WHERE id = ?", amountNative, amountBase, id);
  }

  async delete(id: number): Promise<void> {
    await this.db.run("DELETE FROM balances WHERE id = ?", id);
  }
}
