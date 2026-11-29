/** The Hono app (port of backend/app.py + the Worker middleware). */
import { Hono } from "hono";
import { AccessVerifier } from "./access";
import { type Clock, ZonedClock } from "./clock";
import { type AppEnv, Container, type Env } from "./context";
import { DomainError, HttpError } from "./errors";
import { accounts } from "./routes/accounts";
import { balances } from "./routes/balances";
import { categories, settings, transactions } from "./routes/finance";
import { ValidationError } from "./validation";

export interface AppOptions {
  /** Tests pin "now"; production uses the system clock in env.TIMEZONE. */
  clock?: (env: Env) => Clock;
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

export function createApp(options: AppOptions = {}) {
  const clockFor = options.clock ?? ((env: Env) => new ZonedClock(env.TIMEZONE || "UTC"));
  const authorise = options.authorise ?? accessAuthorised;
  const app = new Hono<AppEnv>();

  app.use("/api/*", async (ctx, next) => {
    if (!(await authorise(ctx.req.raw, ctx.env))) return ctx.json({ detail: "Cloudflare Access is required" }, 403);
    ctx.set("c", new Container(ctx.env.DB, clockFor(ctx.env)));
    await next();
  });

  app.route("/api/accounts", accounts);
  app.route("/api/balances", balances);
  app.route("/api/categories", categories);
  app.route("/api/settings", settings);
  app.route("/api/transactions", transactions);

  app.notFound((ctx) => {
    if (ctx.req.path.startsWith("/api") || !ctx.env.ASSETS) return ctx.json({ detail: "Not Found" }, 404);
    return ctx.env.ASSETS.fetch(ctx.req.raw);
  });

  app.onError((err, ctx) => {
    if (err instanceof ValidationError) return ctx.json({ detail: err.errors }, 422);
    if (err instanceof DomainError) return ctx.json({ detail: err.message }, err.status as 400);
    if (err instanceof HttpError) return ctx.json({ detail: err.detail }, err.status as 400);
    console.error(err);
    return ctx.json({ detail: "Internal Server Error" }, 500);
  });
  return app;
}
