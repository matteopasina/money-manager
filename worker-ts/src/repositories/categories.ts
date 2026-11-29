/** Categories and the keyword rules that assign them (reads; writes come with phase 2). */
import type { Db } from "../db";

export interface Category {
  id: number;
  name: string;
  color: string;
  is_income: boolean;
  is_transfer: boolean;
}

export interface KeywordRule {
  id: number;
  keyword: string;
  category_name: string;
  match_field: string;
  priority: number;
}

interface CategoryRow extends Omit<Category, "is_income" | "is_transfer"> {
  is_income: number;
  is_transfer: number;
}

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

  /** Highest priority first: the order they are applied in. */
  async rules(): Promise<KeywordRule[]> {
    return (await this.db.all<KeywordRule>("SELECT * FROM keyword_rules ORDER BY priority DESC, keyword")).map((r) => ({
      id: r.id, keyword: r.keyword, category_name: r.category_name, match_field: r.match_field, priority: r.priority,
    }));
  }
}
