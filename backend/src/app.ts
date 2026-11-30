/** The Hono app. */
import { Hono } from "hono";
import { AccessVerifier } from "./access";
import { type AppEnv, Container, type Env, type Ports } from "./context";
import { DomainError, HttpError } from "./errors";
import { initDb } from "./init";
import { handleMcpBody } from "./mcp";
import { accounts } from "./routes/accounts";
import { balances } from "./routes/balances";
import { chatRoutes } from "./routes/chat";
import { banks, binanceRoutes, ibRoutes, importRoutes } from "./routes/connections";
import { categories, settings, transactions } from "./routes/finance";
import { analyticsRoutes, assistantRoutes, budgetRoutes, stockRoutes, syncRoutes, usageRoutes } from "./routes/money";
import { movementRoutes } from "./routes/movements";
import { ValidationError } from "./validation";

export interface AppOptions {
  /** The platform adapters for a request's env (production: index.ts; tests: fakes). */
  ports: (env: Env) => Ports;
  /** Tests skip Cloudflare Access (it has its own unit tests). */
  authorise?: (req: Request, env: Env) => Promise<boolean>;
}

const verifiers = new Map<string, AccessVerifier>();

/** Every /api request needs a valid Access token; without the two secrets the
 * Worker refuses them all (fail closed). */
export async function accessAuthorised(req: Request, env: Env): Promise<boolean> {
  if ((env.ALLOW_UNAUTHENTICATED ?? "").toLowerCase() === "true") return true;
  const team = env.ACCESS_TEAM_DOMAIN?.trim();
  const aud = env.ACCESS_AUD?.trim();
  if (!team || !aud) return false;
  const id = `${team}|${aud}`;
  let verifier = verifiers.get(id);
  if (!verifier) verifiers.set(id, (verifier = new AccessVerifier(team, aud)));
  return verifier.verify(req.headers.get("cf-access-jwt-assertion"));
}

/** Seeding and the usage purge run once per isolate (per D1 database). */
let initialised = new WeakMap<D1Database, Promise<void>>();

/** Tests replace the database between cases: start-up runs again. */
export const resetStartup = () => {
  initialised = new WeakMap();
};

export function containerFor(env: Env, ports: Ports): Container {
  return new Container(env.DB, ports);
}

export async function ready(c: Container, d1: D1Database): Promise<void> {
  let done = initialised.get(d1);
  if (!done) {
    done = initDb(c);
    initialised.set(d1, done);
    done.catch(() => initialised.delete(d1));
  }
  await done;
}

export function createApp(options: AppOptions) {
  const authorise = options.authorise ?? accessAuthorised;
  const app = new Hono<AppEnv>();

  app.use("/api/*", async (ctx, next) => {
    if (!(await authorise(ctx.req.raw, ctx.env))) return ctx.json({ detail: "Cloudflare Access is required" }, 403);
    const c = containerFor(ctx.env, options.ports(ctx.env));
    await ready(c, ctx.env.DB);
    ctx.set("c", c);
    await next();
  });

  app.route("/api/accounts", accounts);
  app.route("/api/balances", balances);
  app.route("/api/categories", categories);
  app.route("/api/settings", settings);
  app.route("/api/transactions", transactions);
  app.route("/api/budgets", budgetRoutes);
  app.route("/api/analytics", analyticsRoutes);
  app.route("/api/assistant", assistantRoutes);
  app.route("/api/stock-positions", stockRoutes);
  app.route("/api/sync", syncRoutes);
  app.route("/api/usage", usageRoutes);
  app.route("/api/import", importRoutes);
  app.route("/api/binance", binanceRoutes);
  app.route("/api/ib", ibRoutes);
  for (const [id, routes] of banks) app.route(`/api/${id}`, routes);
  app.route("/api/chat", chatRoutes);
  app.route("/api/movements", movementRoutes);
  // MCP (Streamable HTTP, JSON responses): behind Cloudflare Access like every /api route.
  app.post("/api/mcp", async (ctx) => {
    let body: unknown;
    try {
      body = await ctx.req.json();
    } catch {
      return ctx.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
    }
    const out = await handleMcpBody(ctx.var.c, body);
    return out === null ? ctx.body(null, 202) : ctx.json(out);
  });
  app.get("/api/mcp", (ctx) => ctx.body(null, 405, { Allow: "POST" }));

  app.notFound((ctx) => {
    if (ctx.req.path.startsWith("/api") || !ctx.env.ASSETS) return ctx.json({ detail: "Not Found" }, 404);
    return ctx.env.ASSETS.fetch(ctx.req.raw);
  });

  app.onError((err, ctx) => {
    if (err instanceof ValidationError) return ctx.json({ detail: err.errors }, 422);
    if (err instanceof DomainError) return ctx.json({ detail: err.message }, err.status as 400);
    if (err instanceof HttpError) return ctx.json({ detail: err.detail }, err.status as 400);
    // Never echo internals (or coordinates) to the client.
    console.error(`${ctx.req.method} ${ctx.req.path}: ${err instanceof Error ? err.stack : String(err)}`);
    return ctx.text("Internal Server Error", 500);
  });
  return app;
}

/** Cron Trigger every 30 minutes: the first due integration, one per run
 * (each run gets its own CPU allowance). */
export async function runScheduled(env: Env, ports: Ports) {
  const c = containerFor(env, ports);
  await ready(c, env.DB);
  return c.sync.runAll(false, { limit: 1 });
}
