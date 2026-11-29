/** Guarded write tools for the chat (port of backend/tools/writes.py): they
 * validate inputs and return auditable payloads describing what changed. */
import { matchingCategory, recategoriseAll } from "../categoriser";
import type { Container } from "../context";
import { Conflict } from "../errors";
import { pyFloatOf, pyInt, pyStrValue, truthy } from "../py";
import { type Budget, TOTAL_BUDGET } from "../repositories/budgets";
import type { Category, KeywordRule } from "../repositories/categories";

type In = Record<string, any>;
const MATCH_FIELDS = new Set(["description", "reference", "any"]);
const ok = (payload: Record<string, unknown>) => ({ ok: true, ...payload });
const error = (message: string) => ({ ok: false, error: message });
const get = (inputs: In | null, k: string, d: unknown = null) => (inputs && k in inputs ? inputs[k] : d);
const text = (v: unknown) => pyStrValue(truthy(v) ? v : "");

async function categoryByName(c: Container, name: string): Promise<Category | undefined> {
  const n = name.trim().toLowerCase();
  return (await c.categories.all()).find((cat) => cat.name.toLowerCase() === n);
}

const categoryPayload = (x: Category) => ({ id: x.id, name: x.name, color: x.color, is_income: x.is_income, is_transfer: x.is_transfer });
const rulePayload = (r: KeywordRule) => ({ id: r.id, keyword: r.keyword, category_name: r.category_name, match_field: r.match_field, priority: r.priority });
const budgetPayload = (b: Budget) => ({ id: b.id, category_name: b.category_name, monthly_amount: b.monthly_amount, rollover: b.rollover,
  start_month: b.start_month, active: b.active });

export async function createCategory(c: Container, inputs: In) {
  const name = text(get(inputs, "name")).trim();
  const color = pyStrValue(truthy(get(inputs, "color")) ? get(inputs, "color") : "#6b7280").trim();
  if (!name) return error("Category name is required");
  if (!/^#[0-9a-fA-F]{6}\n?$/.test(color)) return error("Color must be a hex value like #6b7280");
  const existing = await categoryByName(c, name);
  if (existing) return ok({ created: false, category: categoryPayload(existing) });
  try {
    const cat = await c.categories.upsert({ id: null, name, color, is_income: truthy(get(inputs, "is_income", false)),
      is_transfer: truthy(get(inputs, "is_transfer", false)) });
    return ok({ created: true, category: categoryPayload(cat) });
  } catch (err) {
    if (err instanceof Conflict) return error(`Category '${name}' already exists`);
    throw err;
  }
}

export async function createKeywordRule(c: Container, inputs: In) {
  const keyword = text(get(inputs, "keyword")).trim().toLowerCase();
  const categoryName = text(get(inputs, "category_name")).trim();
  const matchField = pyStrValue(truthy(get(inputs, "match_field")) ? get(inputs, "match_field") : "any").trim();
  const priority = pyInt(get(inputs, "priority", 0));
  if (!keyword) return error("Keyword is required");
  const category = await categoryByName(c, categoryName);
  if (!category) return error(`Category '${categoryName}' not found`);
  if (!MATCH_FIELDS.has(matchField)) return error("match_field must be description, reference, or any");
  const existing = (await c.categories.rules()).find((r) => r.keyword === keyword && r.category_name === category.name && r.match_field === matchField);
  if (existing) return ok({ created: false, rule: rulePayload(existing) });
  const rule = await c.categories.upsertRule({ id: null, keyword, category_name: category.name, match_field: matchField, priority });
  return ok({ created: true, rule: rulePayload(rule) });
}

export async function updateTransactionCategory(c: Container, inputs: In) {
  let id: number;
  try {
    id = pyInt(get(inputs, "transaction_id"));
  } catch {
    return error("transaction_id must be an integer");
  }
  const categoryName = text(get(inputs, "category_name")).trim();
  const category = await categoryByName(c, categoryName);
  if (!category) return error(`Category '${categoryName}' not found`);
  const row = await c.transactions.get(id);
  if (!row) return error(`Transaction ${id} not found`);
  await c.transactions.updateCategory(id, category.name);
  return ok({ transaction: { id: row.id, date: row.date, description: row.description, amount: row.amount, old_category: row.category, new_category: category.name } });
}

export async function createBudget(c: Container, inputs: In) {
  const categoryName = text(get(inputs, "category_name")).trim();
  let amount: number;
  try {
    amount = pyFloatOf(get(inputs, "monthly_amount"));
  } catch {
    return error("monthly_amount must be a number greater than 0");
  }
  if (!(amount > 0)) return error("monthly_amount must be greater than 0");
  let target: string;
  if (categoryName === TOTAL_BUDGET) target = TOTAL_BUDGET;
  else {
    const category = await categoryByName(c, categoryName);
    if (!category) return error(`Category '${categoryName}' not found`);
    if (category.is_income || category.is_transfer) return error("Cannot budget an income/transfer category");
    target = category.name;
  }
  const existing = (await c.budgets.all()).find((b) => b.category_name === target);
  if (existing) return ok({ created: false, budget: budgetPayload(existing) });
  try {
    const b = await c.budgets.upsert({ id: null, category_name: target, monthly_amount: amount, rollover: truthy(get(inputs, "rollover", false)),
      start_month: c.clock.today().slice(0, 7), active: truthy(get(inputs, "active", true)) });
    return ok({ created: true, budget: budgetPayload(b) });
  } catch (err) {
    if (err instanceof Conflict) return error(`A budget for '${target}' already exists`);
    throw err;
  }
}

export async function previewReapplyKeywordRules(c: Container, inputs: In) {
  const limit = Math.max(1, Math.min(pyInt(get(inputs, "limit", 20)), 100));
  const rules = await c.categories.rules();
  const changes = [];
  for (const row of await c.transactions.texts()) {
    const next = matchingCategory(row.description, row.reference || "", rules);
    if (next !== null && next !== row.category) {
      changes.push({ id: row.id, date: row.date, description: row.description, amount: row.amount, old_category: row.category, new_category: next });
    }
  }
  return ok({ total_changes: changes.length, sample: changes.slice(0, limit), truncated: changes.length > limit });
}

export async function reapplyKeywordRules(c: Container, inputs: In) {
  if (get(inputs, "confirm") !== true) return error("Set confirm=true only after the user approves the preview");
  return ok({ updated: await recategoriseAll(c.transactions, await c.categories.rules()) });
}
