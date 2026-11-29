import { Hono } from "hono";
import { body } from "../body";
import type { AppEnv } from "../context";
import { HttpError } from "../errors";
import { pathInt, query } from "../params";

const notBlank = (v: string): string => {
  const s = v.trim();
  if (!s) throw new Error("must not be blank");
  return s;
};

export const accounts = new Hono<AppEnv>()
  .get("/", async (ctx) => ctx.json(await ctx.var.c.accounts.all(query(ctx).bool("active_only", false))))
  .post("/", async (ctx) => {
    const { value } = await body<{ name: string; currency: string; account_type: string }>(ctx.req.raw, {
      name: { kind: "str", check: notBlank },
      currency: { kind: "str", default: "EUR", check: notBlank },
      account_type: { kind: "str", default: "other", check: notBlank },
    });
    return ctx.json(await ctx.var.c.accounts.add(value.name, value.currency, value.account_type), 201);
  })
  .get("/fx-rates", async (ctx) => ctx.json(await ctx.var.c.fx.all()))
  .put("/fx-rates/:currency", async (ctx) => {
    const { value } = await body<{ rate: number }>(ctx.req.raw, {
      rate: { kind: "float", check: (v: number) => { if (v <= 0) throw new Error("rate must be greater than 0"); return v; } },
    });
    const c = ctx.var.c;
    await c.fx.upsert(ctx.req.param("currency"), value.rate, c.clock.nowIso());
    return ctx.json({ ok: true });
  })
  .patch("/:account_id", async (ctx) => {
    const id = pathInt(ctx, "account_id");
    const { value } = await body<{ name: string | null; currency: string | null; account_type: string | null; active: boolean | null }>(
      ctx.req.raw, {
        name: { kind: "str", default: null, nullable: true },
        currency: { kind: "str", default: null, nullable: true },
        account_type: { kind: "str", default: null, nullable: true },
        active: { kind: "bool", default: null, nullable: true },
      });
    const c = ctx.var.c;
    const current = await c.accounts.get(id);
    if (!current) throw new HttpError(404, "Account not found");
    await c.accounts.update(id, value.name ?? current.name, value.currency ?? current.currency,
      value.account_type ?? current.account_type, value.active ?? current.active);
    return ctx.json({ ok: true });
  });
