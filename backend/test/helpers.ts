/** Shorthands for tests on a fresh database (the defaults only). */
import type { Container } from "../src/context";
import { addMonths } from "../src/dates";
import { emptyWorld, type World } from "./demo";

export interface Fresh {
  w: World;
  c: Container;
  today: string;
  account(name: string, currency: string, type: string): Promise<number>;
  tx(account: number, day: string, amount: number, category?: string | null, o?: { base?: number; description?: string; reference?: string }): Promise<void>;
  balances(rows: [number, string, number, number][]): Promise<void>;
  rule(keyword: string, category: string, field?: string, priority?: number): Promise<void>;
}

export async function fresh(): Promise<Fresh> {
  const w = await emptyWorld();
  const c = await w.container();
  return {
    w, c, today: c.clock.today(),
    account: async (name, currency, type) => (await c.accounts.add(name, currency, type)).id,
    tx: async (account, day, amount, category = null, o = {}) => {
      await c.transactions.insert([{ account_id: account, date: day, amount, amount_base: o.base ?? amount, category,
        description: o.description ?? "Example", reference: o.reference ?? "" }]);
    },
    balances: async (rows) => {
      await c.balances.upsert(rows);
    },
    rule: async (keyword, category, field = "any", priority = 0) => {
      await c.categories.upsertRule({ id: null, keyword, category_name: category, match_field: field, priority });
    },
  };
}

export const monthsAgo = (iso: string, n: number) => addMonths(iso, -n);
export const firstOfMonth = (iso: string) => `${iso.slice(0, 7)}-01`;
