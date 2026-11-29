/** Categories (reads), settings and transactions. */
import { Hono } from "hono";
import { body } from "../body";
import type { AppEnv } from "../context";
import { pathInt, query } from "../params";
import { SECRET_MASK, SECRET_SETTINGS } from "../repositories/settings";

/** The list endpoint has always serialised floats with 10 decimal places. */
const round10 = (v: unknown): unknown => (typeof v === "number" && !Number.isInteger(v) ? Number(v.toFixed(10)) : v);

export const categories = new Hono<AppEnv>()
  .get("/", async (ctx) => ctx.json(await ctx.var.c.categories.all()))
  .get("/rules", async (ctx) => ctx.json(await ctx.var.c.categories.rules()));

export const settings = new Hono<AppEnv>()
  /** All settings, secrets masked: API keys, tokens and private keys are write-only. */
  .get("/", async (ctx) => {
    const stored = await ctx.var.c.settings.stored();
    return ctx.json(Object.fromEntries(Object.entries(stored).map(([k, v]) => [k, SECRET_SETTINGS.has(k) && v ? SECRET_MASK : v])));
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
