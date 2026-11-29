/** Keyword rules → category (port of backend/categoriser.py). */
import type { KeywordRule } from "./repositories/categories";
import type { TransactionRepository } from "./repositories/transactions";

/** The category of the first matching rule, or null: "no rule matched" stays
 * separate from "Other", so re-applying rules keeps manual categories. */
export function matchingCategory(description: string, reference: string | null, rules: KeywordRule[]): string | null {
  const desc = description.toLowerCase();
  const ref = (reference ?? "").toLowerCase();
  for (const r of rules) {
    const kw = r.keyword;   // stored lowercase
    const matched = r.match_field === "description" ? desc.includes(kw)
      : r.match_field === "reference" ? ref.includes(kw)
        : desc.includes(kw) || ref.includes(kw);
    if (matched) return r.category_name;
  }
  return null;
}

export const categorise = (description: string, reference: string | null, rules: KeywordRule[]): string =>
  matchingCategory(description, reference, rules) ?? "Other";

/** Apply matching rules to every transaction; unmatched rows (and brokerage
 * "Trade" rows) keep their category. Returns how many rows changed. */
export async function recategoriseAll(transactions: TransactionRepository, rules: KeywordRule[]): Promise<number> {
  const updates: [string, number][] = [];
  for (const row of await transactions.texts()) {
    if (row.category === "Trade") continue;
    const next = matchingCategory(row.description, row.reference ?? "", rules);
    if (next !== null && next !== row.category) updates.push([next, row.id]);
  }
  if (updates.length) await transactions.setCategories(updates);
  return updates.length;
}
