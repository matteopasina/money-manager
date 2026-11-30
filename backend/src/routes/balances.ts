import { Hono } from "hono";
import { body, bodyList, type Schema } from "../body";
import type { AppEnv } from "../context";
import { pathInt } from "../params";
import type { BalanceRow } from "../repositories/balances";

interface BalanceIn {
  account_id: number;
  date: string;
  amount_native: number;
  amount_base: number;
}

const BALANCE: Schema = {
  account_id: { kind: "int" }, date: { kind: "str" }, amount_native: { kind: "float" }, amount_base: { kind: "float" },
};
const AMOUNTS: Schema = { amount_native: { kind: "float" }, amount_base: { kind: "float" } };

const row = (b: BalanceIn): BalanceRow => [b.account_id, b.date, b.amount_native, b.amount_base];

export const balances = new Hono<AppEnv>()
  .get("/", async (ctx) => ctx.json(await ctx.var.c.balances.rows()))
  .post("/", async (ctx) => {
    const { value } = await body<BalanceIn>(ctx.req.raw, BALANCE);
    return ctx.json({ inserted: await ctx.var.c.balances.upsert([row(value)]) }, 201);
  })
  .post("/batch", async (ctx) => {
    const rows = await bodyList<BalanceIn>(ctx.req.raw, BALANCE);
    return ctx.json({ inserted: await ctx.var.c.balances.upsert(rows.map(row)) }, 201);
  })
  .put("/:balance_id", async (ctx) => {
    const id = pathInt(ctx, "balance_id");
    const { value } = await body<BalanceIn>(ctx.req.raw, AMOUNTS);
    await ctx.var.c.balances.update(id, value.amount_native, value.amount_base);
    return ctx.json({ ok: true });
  })
  .delete("/:balance_id", async (ctx) => {
    await ctx.var.c.balances.delete(pathInt(ctx, "balance_id"));
    return ctx.json({ ok: true });
  });
