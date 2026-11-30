/** Bank and broker connections, and file imports. */
import { Hono } from "hono";
import { registry } from "../adapters/registry";
import type { Bal, Txn } from "../adapters/base";
import { categorise } from "../categoriser";
import type { AppEnv, Container } from "../context";
import { HttpError } from "../errors";
import { BBVA, type Bank, REVOLUT } from "../integrations/enableBanking";
import { query } from "../params";
import { ValidationError } from "../validation";

function bankRoutes(bank: Bank) {
  return new Hono<AppEnv>()
    .get("/aspsps", async (ctx) => {
      const q = query(ctx);
      return ctx.json(await ctx.var.c.banks[bank.id].aspsps(q.str("country") ?? bank.country, q.str("search") ?? bank.search));
    })
    .post("/connect", async (ctx) =>
      ctx.json(await ctx.var.c.banks[bank.id].connect(query(ctx).str("redirect_uri") ?? "https://localhost:5173/connections")))
    .post("/exchange-code", async (ctx) => ctx.json(await ctx.var.c.banks[bank.id].exchangeCode(query(ctx).requiredStr("code"))))
    .get("/link-status", async (ctx) => ctx.json(await ctx.var.c.banks[bank.id].linkStatus()))
    .post("/sync/transactions", async (ctx) => {
      const q = query(ctx);
      const accountId = q.requiredInt("account_id");
      const days = q.int("days", 90, { ge: 1, le: 90 });
      return ctx.json(await ctx.var.c.banks[bank.id].syncTransactions(accountId, days));
    })
    .post("/sync/balances", async (ctx) => ctx.json(await ctx.var.c.banks[bank.id].syncBalances(query(ctx).requiredInt("account_id"))));
}

export const banks = [REVOLUT, BBVA].map((b) => [b.id, bankRoutes(b)] as const);

export const binanceRoutes = new Hono<AppEnv>()
  .post("/sync/transactions", async (ctx) => ctx.json(await ctx.var.c.binance.syncTransactions(query(ctx).requiredInt("account_id"))))
  .post("/sync/portfolio", async (ctx) => ctx.json(await ctx.var.c.binance.syncPortfolio(query(ctx).requiredInt("account_id"))));

export const ibRoutes = new Hono<AppEnv>()
  .post("/sync/transactions", async (ctx) => ctx.json(await ctx.var.c.ib.syncTransactions(query(ctx).requiredInt("account_id"))))
  .post("/sync/nav", async (ctx) => ctx.json(await ctx.var.c.ib.syncNav(query(ctx).requiredInt("account_id"))));

const adaptersFor = (c: Container) => registry(() => c.clock.now().toISOString().slice(0, 10));

/** The multipart form: file, adapter_name, account_id (with FastAPI's 422s). */
async function uploadForm(req: Request) {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    form = new FormData();
  }
  const errors = [];
  const file = form.get("file");
  const adapterName = form.get("adapter_name");
  const accountId = form.get("account_id");
  if (!(file instanceof File)) errors.push({ type: "missing", loc: ["body", "file"], msg: "Field required", input: null });
  if (typeof adapterName !== "string") errors.push({ type: "missing", loc: ["body", "adapter_name"], msg: "Field required", input: null });
  if (typeof accountId !== "string") errors.push({ type: "missing", loc: ["body", "account_id"], msg: "Field required", input: null });
  else if (!/^\s*[-+]?\d+\s*$/.test(accountId)) {
    errors.push({ type: "int_parsing", loc: ["body", "account_id"], msg: "Input should be a valid integer, unable to parse string as an integer", input: accountId });
  }
  if (errors.length) throw new ValidationError(errors);
  return { data: new Uint8Array(await (file as File).arrayBuffer()), adapterName: adapterName as string, accountId: Number(accountId) };
}

async function parseUpload(c: Container, req: Request) {
  const { data, adapterName, accountId } = await uploadForm(req);
  const adapter = adaptersFor(c).get(adapterName);
  if (!adapter) throw new HttpError(400, `Unknown adapter: ${adapterName}`);
  const account = await c.accounts.get(accountId);
  if (!account) throw new HttpError(400, `Account ${accountId} not found`);
  const rules = adapter.IMPORTS === "transactions" ? await c.categories.rules() : [];
  const records = await adapter.parse({
    data, accountId: account.id, accountCurrency: account.currency, baseCurrency: await c.settings.baseCurrency(),
    getRate: (cur) => c.fx.rate(cur), categorise: adapter.IMPORTS === "transactions" ? (d, r) => categorise(d, r, rules) : undefined,
  });
  return { imports: adapter.IMPORTS, records };
}

export const importRoutes = new Hono<AppEnv>()
  .get("/adapters", (ctx) => ctx.json([...adaptersFor(ctx.var.c).values()].map((a) => ({ name: a.NAME, file_types: a.FILE_TYPES, imports: a.IMPORTS }))))
  .post("/preview", async (ctx) => {
    const { imports, records } = await parseUpload(ctx.var.c, ctx.req.raw);
    const preview = imports === "transactions"
      ? (records as Txn[]).map((r) => ({ date: r.date, description: r.description, amount: r.amount, category: r.category, reference: r.reference }))
      : (records as Bal[]).map((r) => ({ date: r.date, amount_native: r.amount_native, amount_base: r.amount_base }));
    return ctx.json({ total: records.length, imports, preview });
  })
  .post("/confirm", async (ctx) => {
    const c = ctx.var.c;
    const { imports, records } = await parseUpload(c, ctx.req.raw);
    if (imports === "transactions") {
      const [inserted, skipped] = await c.transactions.insert(records as Txn[]);
      return ctx.json({ inserted, skipped });
    }
    const inserted = await c.balances.upsert((records as Bal[]).map((r) => [r.account_id, r.date, r.amount_native, r.amount_base]));
    return ctx.json({ inserted, skipped: 0 });
  });
