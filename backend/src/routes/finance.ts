/** Categories and rules, settings, transactions. */
import { Hono } from "hono";
import { body, type Schema } from "../body";
import { recategoriseAll } from "../categoriser";
import type { AppEnv, Container } from "../context";
import { HttpError } from "../errors";
import { pathInt, query } from "../params";
import type { Category, KeywordRule } from "../repositories/categories";
import { SECRET_MASK, SECRET_SETTINGS } from "../secrets";

/** The list endpoint has always serialised floats with 10 decimal places. */
const round10 = (v: unknown): unknown => (typeof v === "number" && !Number.isInteger(v) ? Number(v.toFixed(10)) : v);

const CATEGORY: Schema = {
  name: { kind: "str", strip: true, minLength: 1 }, color: { kind: "str", default: "#6b7280" },
  is_income: { kind: "bool", default: false }, is_transfer: { kind: "bool", default: false },
};
const RULE: Schema = {
  keyword: { kind: "str", strip: true, minLength: 1 }, category_name: { kind: "str" },
  match_field: { kind: "str", default: "any", choices: ["description", "reference", "any"] }, priority: { kind: "int", default: 0 },
};

async function rule(c: Container, b: KeywordRule, id: number | null = null): Promise<KeywordRule> {
  if (!(await c.categories.all()).some((x) => x.name === b.category_name)) throw new HttpError(400, "Rule category not found");
  return { ...b, id };
}

export const categories = new Hono<AppEnv>()
  .get("/", async (ctx) => ctx.json(await ctx.var.c.categories.all()))
  .post("/", async (ctx) => {
    const { value } = await body<Category>(ctx.req.raw, CATEGORY);
    return ctx.json(await ctx.var.c.categories.upsert({ ...value, id: null }), 201);
  })
  .post("/reset-colors", async (ctx) => ctx.json({ updated: await ctx.var.c.categories.resetDefaultColors() }))
  .get("/rules", async (ctx) => ctx.json(await ctx.var.c.categories.rules()))
  .post("/rules", async (ctx) => {
    const { value } = await body<KeywordRule>(ctx.req.raw, RULE);
    return ctx.json(await ctx.var.c.categories.upsertRule(await rule(ctx.var.c, value)), 201);
  })
  .post("/rules/reapply", async (ctx) => {
    const c = ctx.var.c;
    return ctx.json({ updated: await recategoriseAll(c.transactions, await c.categories.rules()) });
  })
  .post("/rules/seed-defaults", async (ctx) => {
    const [inserted, skipped] = await ctx.var.c.categories.seedDefaultRules();
    return ctx.json({ inserted, skipped });
  })
  .put("/rules/:rule_id", async (ctx) => {
    const id = pathInt(ctx, "rule_id");
    const { value } = await body<KeywordRule>(ctx.req.raw, RULE);
    await ctx.var.c.categories.upsertRule(await rule(ctx.var.c, value, id));
    return ctx.json({ ok: true });
  })
  .delete("/rules/:rule_id", async (ctx) => {
    await ctx.var.c.categories.deleteRule(pathInt(ctx, "rule_id"));
    return ctx.json({ ok: true });
  })
  .put("/:category_id", async (ctx) => {
    const id = pathInt(ctx, "category_id");
    const { value } = await body<Category>(ctx.req.raw, CATEGORY);
    await ctx.var.c.categories.upsert({ ...value, id });
    return ctx.json({ ok: true });
  })
  .delete("/:category_id", async (ctx) => {
    await ctx.var.c.categories.delete(pathInt(ctx, "category_id"));
    return ctx.json({ ok: true });
  });

export const settings = new Hono<AppEnv>()
  /** All settings, secrets masked: API keys, tokens and private keys are write-only. */
  .get("/", async (ctx) => {
    const stored = await ctx.var.c.settings.stored();
    return ctx.json(Object.fromEntries(Object.entries(stored).map(([k, v]) => [k, SECRET_SETTINGS.has(k) && v ? SECRET_MASK : v])));
  })
  .put("/:key", async (ctx) => {
    const key = ctx.req.param("key");
    const { value } = await body<{ value: string }>(ctx.req.raw, { value: { kind: "str" } });
    // Writing the mask back means "unchanged": save-all flows must not clobber a stored secret.
    if (SECRET_SETTINGS.has(key) && value.value === SECRET_MASK) return ctx.json({ ok: true, unchanged: true });
    await ctx.var.c.settings.set(key, value.value);
    return ctx.json({ ok: true });
  });

export const transactions = new Hono<AppEnv>()
  .get("/", async (ctx) => {
    const q = query(ctx);
    const rows = await ctx.var.c.transactions.rows({ accountId: q.int("account_id", null), start: q.str("start"), end: q.str("end") });
    return ctx.json(rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, round10(v)]))));
  })
  .get("/monthly-spend", async (ctx) => {
    const months = query(ctx).int("months", 6, { ge: 1, le: 120 });
    const c = ctx.var.c;
    return ctx.json({ monthly_spend: (await c.transactions.cashFlowAverages(c.clock.today(), months)).spending });
  })
  .get("/avg-income", async (ctx) => {
    const c = ctx.var.c;
    const a = await c.transactions.cashFlowAverages(c.clock.today());
    return ctx.json({ mean: a.income, median: a.income_median });
  })
  .patch("/:transaction_id/category", async (ctx) => {
    const id = pathInt(ctx, "transaction_id");
    const { value } = await body<{ category: string | null }>(ctx.req.raw, { category: { kind: "str", default: null, nullable: true } });
    await ctx.var.c.transactions.updateCategory(id, value.category);
    return ctx.json({ ok: true });
  });
