import { describe, expect, it } from "vitest";
import { categorise, matchingCategory, recategoriseAll } from "../src/categoriser";
import type { KeywordRule } from "../src/repositories/categories";
import { emptyWorld } from "./demo";

const rule = (id: number, keyword: string, category: string, field = "any", priority = 10): KeywordRule =>
  ({ id, keyword, category_name: category, match_field: field, priority });

async function withTransactions(rows: { description: string; category: string | null; amount: number }[]) {
  const w = await emptyWorld();
  const c = await w.container();
  const acc = await c.accounts.add("Test", "EUR", "liquid");
  await c.transactions.insert(rows.map((r, i) => ({ account_id: acc.id, date: `2024-01-0${i + 1}`, description: r.description,
    amount: r.amount, amount_base: r.amount, category: r.category, reference: "" })));
  return c;
}

describe("categoriser", () => {
  it("matches the description, case-insensitively", () => {
    expect(categorise("Amazon purchase", "", [rule(1, "amazon", "Shopping")])).toBe("Shopping");
    expect(categorise("AMAZON PRIME", "", [rule(1, "amazon", "Shopping")])).toBe("Shopping");
  });

  it("falls back to Other, keeping 'no match' distinct", () => {
    expect(categorise("unknown vendor", "", [])).toBe("Other");
    expect(matchingCategory("unknown vendor", "", [])).toBeNull();
  });

  it("matches only the field the rule names", () => {
    expect(categorise("random description", "REF123", [rule(1, "ref123", "Bills", "reference")])).toBe("Bills");
    expect(categorise("unrelated", "amazon ref", [rule(1, "amazon", "Shopping", "description")])).toBe("Other");
  });

  it("applies the highest priority first", () => {
    const rules = [rule(1, "amazon", "Shopping", "any", 10), rule(2, "amazon", "Other", "any", 1)].sort((a, b) => b.priority - a.priority);
    expect(categorise("amazon", "", rules)).toBe("Shopping");
  });

  it("re-applies rules to stored transactions", async () => {
    const c = await withTransactions([{ description: "amazon purchase", category: null, amount: -10 }]);
    expect(await recategoriseAll(c.transactions, [rule(1, "amazon", "Shopping")])).toBe(1);
    expect((await c.transactions.rows())[0].category).toBe("Shopping");
  });

  it("keeps unmatched, adapter and manual categories", async () => {
    const c = await withTransactions([{ description: "BUY 3 ANX @ 10", category: "Trade", amount: -30 }, { description: "Local merchant", category: "Food", amount: -10 }]);
    expect(await recategoriseAll(c.transactions, [rule(1, "amazon", "Shopping")])).toBe(0);
    expect(new Set((await c.transactions.rows()).map((r) => r.category))).toEqual(new Set(["Trade", "Food"]));
  });

  it("counts only rows that change", async () => {
    const c = await withTransactions([{ description: "Amazon one", category: "Other", amount: -10 }, { description: "Amazon two", category: "Shopping", amount: -20 }]);
    expect(await recategoriseAll(c.transactions, [rule(1, "amazon", "Shopping")])).toBe(1);
  });
});
