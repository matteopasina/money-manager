/** Budgets, analytics, assistant, stock positions, sync and usage. */
import { Hono } from "hono";
import { body } from "../body";
import type { AppEnv } from "../context";
import { HttpError, InvalidInput } from "../errors";
import { message } from "../integrations/base";
import { pathInt, query } from "../params";
import { floatRepr } from "../py";
import * as analytics from "../services/analytics";
import * as assistant from "../services/assistant";
import * as budgets from "../services/budgets";
import * as usage from "../services/usage";

const BUDGET = {
  category_name: { kind: "str" }, monthly_amount: { kind: "float", gt: 0 }, rollover: { kind: "bool", default: false },
  active: { kind: "bool", default: true },
} as const;
type BudgetIn = { category_name: string; monthly_amount: number; rollover: boolean; active: boolean };

export const budgetRoutes = new Hono<AppEnv>()
  .get("/", async (ctx) => ctx.json(await budgets.overview(ctx.var.c)))
  .post("/", async (ctx) => {
    const { value: b } = await body<BudgetIn>(ctx.req.raw, BUDGET);
    return ctx.json(await budgets.create(ctx.var.c, b.category_name, b.monthly_amount, b.rollover, b.active), 201);
  })
  .get("/history", async (ctx) => ctx.json(await budgets.history(ctx.var.c, query(ctx).int("months", 6, { ge: 1, le: 36 }))))
  .get("/suggest", async (ctx) => ctx.json(await budgets.suggestions(ctx.var.c)))
  .put("/:budget_id", async (ctx) => {
    const id = pathInt(ctx, "budget_id");
    const { value: b } = await body<BudgetIn>(ctx.req.raw, BUDGET);
    await budgets.update(ctx.var.c, id, b.category_name, b.monthly_amount, b.rollover, b.active);
    return ctx.json({ ok: true });
  })
  .delete("/:budget_id", async (ctx) => {
    await ctx.var.c.budgets.delete(pathInt(ctx, "budget_id"));
    return ctx.json({ ok: true });
  });

const positiveRate = (v: number) => {
  if (v <= -100) throw new Error("rates must be greater than -100%");
  return v;
};

export const analyticsRoutes = new Hono<AppEnv>()
  .get("/account-returns", async (ctx) => ctx.json(await analytics.accountReturns(ctx.var.c)))
  .get("/forecast", async (ctx) => ctx.json(await analytics.forecast(ctx.var.c, query(ctx).int("months_ahead", 12, { ge: 1, le: 120 }))))
  .post("/fire", async (ctx) => {
    const { value } = await body<analytics.FireParams>(ctx.req.raw, {
      target_amount: { kind: "float" },
      annual_return_pct: { kind: "float", default: 7.0, check: positiveRate },
      cash_return_pct: { kind: "float", default: 2.0, check: positiveRate },
      inflation_pct: { kind: "float", default: 2.0, check: positiveRate },
      monthly_contribution: { kind: "float", default: null, nullable: true },
      withdrawal_rate_pct: { kind: "float", default: 4.0, check: (v: number) => {
        if (v <= 0) throw new Error("withdrawal_rate_pct must be greater than 0");
        return v;
      } },
      monthly_expenses: { kind: "float", default: null, nullable: true },
    });
    return ctx.json(await analytics.fireProjection(ctx.var.c, value));
  });

export const assistantRoutes = new Hono<AppEnv>()
  .get("/insights", async (ctx) => {
    const c = ctx.var.c;
    const fallback = await assistant.fallbackInsights(c);
    const ai = await assistant.aiInsights(c, fallback);
    return ctx.json({ insights: ai && ai.length ? ai : fallback, generated_at: c.clock.localNowIso(), ai_enabled: Boolean(await c.settings.get("llm_model", "")) });
  })
  .get("/cleanup", async (ctx) => ctx.json(await assistant.findUncategorizedTransactions(ctx.var.c, query(ctx).int("limit", 80))))
  .get("/keyword-rule-suggestions", async (ctx) => ctx.json(await assistant.suggestKeywordRules(ctx.var.c, query(ctx).int("limit", 12))))
  .get("/budget-risks", async (ctx) => ctx.json(await assistant.budgetRiskReport(ctx.var.c, query(ctx).str("month"))))
  .get("/review", async (ctx) => ctx.json(await assistant.monthlyReview(ctx.var.c, query(ctx).str("month"))));

export const stockRoutes = new Hono<AppEnv>()
  .get("/", async (ctx) => {
    const c = ctx.var.c;
    const accounts = new Map((await c.accounts.all()).map((a) => [a.id, a]));
    return ctx.json(Object.entries(await c.msft.positions()).filter(([i]) => accounts.has(Number(i)))
      .map(([i, p]) => ({ account_id: Number(i), account: accounts.get(Number(i))!.name, symbol: "MSFT", ...p })));
  })
  .put("/:account_id", async (ctx) => {
    const id = pathInt(ctx, "account_id");
    const { value } = await body<{ quantity: number }>(ctx.req.raw, { quantity: { kind: "float", ge: 0, finite: true } });
    const c = ctx.var.c;
    const account = await c.accounts.get(id);
    if (!account) throw new HttpError(404, "Account not found");
    if (account.account_type !== "stocks") throw new HttpError(422, "Choose a stock account");
    await c.msft.saveQuantity(id, value.quantity);
    return ctx.json({ ok: true });
  })
  .post("/sync", async (ctx) => {
    const c = ctx.var.c;
    try {
      const msg = await c.msft.sync();
      await c.sync.record("msft", "success", msg);
      return ctx.json({ message: msg });
    } catch (err) {
      await c.sync.record("msft", "error", message(err).slice(0, 300));
      throw new HttpError(502, `MSFT valuation unavailable; previous balances preserved. ${message(err).slice(0, 200)}`);
    }
  });

export const syncRoutes = new Hono<AppEnv>()
  .get("/status", async (ctx) => ctx.json(await ctx.var.c.sync.status()))
  .post("/run-now", async (ctx) => {
    const c = ctx.var.c;
    // One integration per request, so each gets a request's full CPU allowance.
    const results = await c.sync.runAll(true, { only: query(ctx).str("integration") });
    return ctx.json({ ...await c.sync.status(), results });
  })
  .put("/settings", async (ctx) => {
    const { value } = await body<{ enabled: boolean; interval_hours: number }>(ctx.req.raw, {
      enabled: { kind: "bool" },
      interval_hours: { kind: "float", check: (v: number) => {
        if (v < 1) throw new Error("interval_hours must be >= 1");
        return v;
      } },
    });
    const c = ctx.var.c;
    await c.settings.set("auto_sync_enabled", value.enabled ? "true" : "false");
    await c.settings.set("auto_sync_interval_hours", floatRepr(value.interval_hours));
    return ctx.json({ ok: true });
  });

export const usageRoutes = new Hono<AppEnv>()
  .post("/events", async (ctx) => {
    const { value } = await body<{ events: unknown[] }>(ctx.req.raw, { events: { kind: "list", default: [], maxLength: usage.MAX_BATCH } });
    return ctx.json(await usage.recordEvents(ctx.var.c, value.events));
  })
  .get("/summary", async (ctx) => ctx.json(await usage.summary(ctx.var.c, query(ctx).int("days", 90, { ge: 1, le: usage.RETENTION_DAYS }))))
  .get("/summary.md", async (ctx) => {
    const days = query(ctx).int("days", 90, { ge: 1, le: usage.RETENTION_DAYS });
    return ctx.body(await usage.summaryMarkdown(ctx.var.c, days), 200, { "content-type": "text/markdown; charset=utf-8" });
  })
  .delete("/events", async (ctx) => ctx.json({ deleted: await usage.clearEvents(ctx.var.c) }));

export { InvalidInput };
