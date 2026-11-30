import { type Db, isConstraint } from "../db";
import { Conflict } from "../errors";

export interface Account {
  id: number;
  name: string;
  currency: string;
  account_type: string;
  active: boolean;
}

interface AccountRow {
  id: number;
  name: string;
  currency: string;
  account_type: string;
  active: number;
}

const account = (r: AccountRow): Account =>
  ({ id: r.id, name: r.name, currency: r.currency, account_type: r.account_type, active: Boolean(r.active) });

export class AccountRepository {
  constructor(private readonly db: Db) {}

  async all(activeOnly = false): Promise<Account[]> {
    const where = activeOnly ? " WHERE active = 1" : "";
    return (await this.db.all<AccountRow>(`SELECT * FROM accounts${where} ORDER BY account_type, name`)).map(account);
  }

  async get(id: number): Promise<Account | null> {
    const row = await this.db.first<AccountRow>("SELECT * FROM accounts WHERE id = ?", id);
    return row ? account(row) : null;
  }

  async add(name: string, currency: string, accountType: string): Promise<Account> {
    try {
      const r = await this.db.run("INSERT INTO accounts (name, currency, account_type) VALUES (?, ?, ?)",
        name, currency.toUpperCase(), accountType);
      return { id: r.meta.last_row_id, name, currency: currency.toUpperCase(), account_type: accountType, active: true };
    } catch (err) {
      if (isConstraint(err, "accounts.name")) throw new Conflict("Account name already exists");
      throw err;
    }
  }

  async update(id: number, name: string, currency: string, accountType: string, active: boolean): Promise<void> {
    await this.db.run("UPDATE accounts SET name = ?, currency = ?, account_type = ?, active = ? WHERE id = ?",
      name, currency.toUpperCase(), accountType, active ? 1 : 0, id);
  }
}
