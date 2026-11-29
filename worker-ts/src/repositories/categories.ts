/** Categories and the keyword rules that assign them. */
import { type Db, isConstraint, type Statement } from "../db";
import { Conflict, NotFound } from "../errors";
import { DEFAULT_CATEGORIES, DEFAULT_RULES } from "../generated/seed";

export interface Category {
  id: number | null;
  name: string;
  color: string;
  is_income: boolean;
  is_transfer: boolean;
}

export interface KeywordRule {
  id: number | null;
  keyword: string;
  category_name: string;
  match_field: string;
  priority: number;
}

interface CategoryRow {
  id: number;
  name: string;
  color: string;
  is_income: number;
  is_transfer: number;
}

/** Tables that reference a category by name (no FK): renamed together. */
const REFERENCES: [string, string][] = [["transactions", "category"], ["keyword_rules", "category_name"], ["budgets", "category_name"]];

const rule = (r: KeywordRule): KeywordRule =>
  ({ id: r.id, keyword: r.keyword, category_name: r.category_name, match_field: r.match_field, priority: r.priority });

export class CategoryRepository {
  constructor(private readonly db: Db) {}

  async all(): Promise<Category[]> {
    return (await this.db.all<CategoryRow>("SELECT * FROM categories ORDER BY name")).map((r) => ({
      id: r.id, name: r.name, color: r.color, is_income: Boolean(r.is_income), is_transfer: Boolean(r.is_transfer),
    }));
  }

  /** Transfer categories, excluded from both incoming cash and spending. */
  async transferNames(): Promise<Set<string>> {
    return new Set((await this.db.all<{ name: string }>("SELECT name FROM categories WHERE is_transfer = 1")).map((r) => r.name));
  }

  /** Insert, or update by id; a rename is carried to transactions, rules and
   * budgets. NotFound for an unknown id, Conflict for a duplicate name. */
  async upsert(cat: Category): Promise<Category> {
    try {
      if (cat.id) {
        const previous = await this.db.value<string>("SELECT name FROM categories WHERE id = ?", cat.id);
        if (previous === null) throw new NotFound("Category not found");
        const statements: Statement[] = [[
          "UPDATE categories SET name=?, color=?, is_income=?, is_transfer=? WHERE id=?",
          [cat.name, cat.color, cat.is_income ? 1 : 0, cat.is_transfer ? 1 : 0, cat.id]]];
        if (previous !== cat.name) {
          for (const [table, column] of REFERENCES) {
            statements.push([`UPDATE ${table} SET ${column} = ? WHERE ${column} = ?`, [cat.name, previous]]);
          }
        }
        await this.db.batch(statements);
        return cat;
      }
      const r = await this.db.run("INSERT INTO categories (name, color, is_income, is_transfer) VALUES (?, ?, ?, ?)",
        cat.name, cat.color, cat.is_income ? 1 : 0, cat.is_transfer ? 1 : 0);
      return { ...cat, id: r.meta.last_row_id };
    } catch (err) {
      if (isConstraint(err)) throw new Conflict("A category with this name already exists");
      throw err;
    }
  }

  async delete(id: number): Promise<void> {
    await this.db.run("DELETE FROM categories WHERE id = ?", id);
  }

  /** Default categories back to their default color (on demand only). */
  async resetDefaultColors(): Promise<number> {
    return this.db.executeMany("UPDATE categories SET color=? WHERE name=?", DEFAULT_CATEGORIES.map(([name, color]) => [color, name]));
  }

  /** Highest priority first: the order they are applied in. */
  async rules(): Promise<KeywordRule[]> {
    return (await this.db.all<KeywordRule>("SELECT * FROM keyword_rules ORDER BY priority DESC, keyword")).map(rule);
  }

  async upsertRule(r: KeywordRule): Promise<KeywordRule> {
    const keyword = r.keyword.toLowerCase();
    if (r.id) {
      await this.db.run("UPDATE keyword_rules SET keyword=?, category_name=?, match_field=?, priority=? WHERE id=?",
        keyword, r.category_name, r.match_field, r.priority, r.id);
      return r;
    }
    const res = await this.db.run("INSERT INTO keyword_rules (keyword, category_name, match_field, priority) VALUES (?, ?, ?, ?)",
      keyword, r.category_name, r.match_field, r.priority);
    return { id: res.meta.last_row_id, keyword, category_name: r.category_name, match_field: r.match_field, priority: r.priority };
  }

  async deleteRule(id: number): Promise<void> {
    await this.db.run("DELETE FROM keyword_rules WHERE id = ?", id);
  }

  /** Insert the default rules whose keyword is not there yet. [inserted, skipped]. */
  async seedDefaultRules(): Promise<[number, number]> {
    const existing = new Set((await this.db.all<{ keyword: string }>("SELECT keyword FROM keyword_rules")).map((r) => r.keyword.toLowerCase()));
    const fresh = DEFAULT_RULES.filter(([kw]) => !existing.has(kw.toLowerCase()));
    await this.db.executeMany("INSERT INTO keyword_rules (keyword, category_name, match_field, priority) VALUES (?, ?, ?, ?)", fresh);
    return [fresh.length, DEFAULT_RULES.length - fresh.length];
  }
}
