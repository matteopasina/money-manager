/** The golden-test world: the demo DB (test/fixtures/demo.json: invented
 * data, "today" frozen at 2026-11-15), the app wired to fakes for every port,
 * and helpers that mirror the Python fixtures (fake_web, fake_llm, fake_binance). */
import { applyD1Migrations, env } from "cloudflare:test";
import { containerFor, createApp, ready, resetStartup } from "../src/app";
import type { Container } from "../src/context";
import { ZonedClock } from "../src/clock";
import type { Ports } from "../src/context";
import { HttpStatusError, TransportError, response, type HttpClient } from "../src/http";
import { resetTokenCache } from "../src/integrations/enableBanking";
import type { BinanceClient } from "../src/integrations/binance";
import type { Completion, LlmClient } from "../src/llm";
import { webCryptoRs256 } from "../src/rs256";
import { FernetSecretStore } from "../src/secrets";
import fixture from "./fixtures/demo.json";

declare global {
  namespace Cloudflare {
    interface Env {
      DB: D1Database;
      TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
    }
  }
}

const b64 = (s: string) => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
export const FROZEN_NOW = Date.parse(`${fixture.frozen_now.replace(" ", "T")}Z`);
export const importFile = (name: string) => {
  const f = (fixture.imports as Record<string, { filename: string; data: string }>)[name];
  return { filename: f.filename, data: b64(f.data) };
};

// The bundled datasets, as data: URLs (vite ?inline), decoded once.
const GEO = import.meta.glob("../geodata/*.{gz,geojson}", { eager: true, query: "?inline", import: "default" }) as Record<string, string>;
const geodata = Object.fromEntries(Object.entries(GEO).map(([path, url]) => [path.split("/").at(-1)!, b64(url.slice(url.indexOf(",") + 1))]));
const resources = { readBytes: async (name: string) => geodata[name] ?? null };
/** A throwaway Fernet key for the tests (32 readable bytes, url-safe base64). */
export const TEST_FERNET_KEY = btoa("test-only-key-not-a-secret-00000");

// ── fake_web ──

interface Route { method: string; prefix: string; status: number; json?: unknown; text?: string; error?: string; used?: boolean }

export class FakeWeb implements HttpClient {
  routes: Route[] = [];
  calls: Record<string, unknown>[] = [];

  reset() {
    this.routes = [];
    return this;
  }

  add(method: string, prefix: string, o: { status?: number; json?: unknown; text?: string; error?: string } = {}) {
    // A response that already served a call is replaced, so "add, call, add, call" reads top to bottom.
    this.routes = this.routes.filter((r) => !(r.used && r.method === method && r.prefix === prefix));
    this.routes.push({ method, prefix, status: o.status ?? 200, json: o.json, text: o.text, error: o.error });
    return this;
  }

  private take(method: string, url: string): Route {
    const matches = this.routes.filter((r) => r.method === method && url.startsWith(r.prefix));
    if (!matches.length) throw new Error(`unexpected ${method} ${url}`);
    const route = matches[0];
    if (matches.length > 1) this.routes.splice(this.routes.indexOf(route), 1);
    else route.used = true;
    return route;
  }

  private static body(r: Route) {
    return new TextEncoder().encode(r.text !== undefined ? r.text : JSON.stringify(r.json ?? {}));
  }

  private record(method: string, url: string, o: { params?: Record<string, string>; json?: unknown; headers?: Record<string, string> }) {
    const entry: Record<string, unknown> = { lib: "httpx", method, url };
    if (o.params !== undefined) entry.params = { ...o.params };
    if (o.json !== undefined) entry.json = o.json;
    entry.auth = String(o.headers?.Authorization ?? "").startsWith("Bearer ");
    this.calls.push(entry);
    const route = this.take(method, url);
    if (route.error) throw new TransportError(route.error);
    return response(route.status, FakeWeb.body(route));
  }

  async get(url: string, o: { headers?: Record<string, string>; params?: Record<string, string> } = {}) {
    return this.record("GET", url, o);
  }

  async post(url: string, o: { headers?: Record<string, string>; json?: unknown } = {}) {
    return this.record("POST", url, o);
  }

  async read(url: string) {
    this.calls.push({ lib: "urllib", method: "GET", url });
    const route = this.take("GET", url);
    if (route.error) throw new TransportError(route.error);
    if (route.status >= 400) throw new HttpStatusError(route.status, `HTTP Error ${route.status}: error`);
    return FakeWeb.body(route);
  }
}

// ── fake_llm ──

export class FakeLlm implements LlmClient {
  requests: Record<string, any>[] = [];
  constructor(private readonly script: (Completion | Error)[]) {}

  async complete(kwargs: Record<string, unknown>): Promise<Completion> {
    this.requests.push(JSON.parse(JSON.stringify(kwargs)));
    const step = this.script.length > 1 ? this.script.shift()! : this.script[0];
    if (step instanceof Error) throw step;
    return step;
  }
}

export const toolCall = (i: number, name: string, args: unknown) =>
  ({ id: `call_${i}`, type: "function", function: { name, arguments: JSON.stringify(args) } });
export const completion = (content: string | null = null, toolCalls: ReturnType<typeof toolCall>[] | null = null): Completion =>
  ({ choices: [{ finish_reason: toolCalls ? "tool_calls" : "stop", message: { content, tool_calls: toolCalls } }] });

// ── fake_binance ──

export class FakeBinance {
  calls: unknown[] = [];
  fail = new Set<string>();

  factory = (key: string, secret: string): BinanceClient => {
    this.calls.push(["init", key === "test-key", secret === "test-secret"]);
    const rec = (name: string, kw: Record<string, unknown>, value: unknown) => {
      this.calls.push([name, Object.keys(kw ?? {}).sort()]);
      if (this.fail.has(name)) return Promise.reject(new Error(`${name} unavailable`));
      return Promise.resolve(value);
    };
    return {
      get_deposit_history: (kw) => rec("get_deposit_history", kw, [
        { coin: "USDT", amount: "100", insertTime: 1793000000000, txId: "dep-1" },
        { coin: "BTC", amount: "0", insertTime: 1793000000000 },
        { coin: "ETH", amount: "0.5", insertTime: "2026-10-01 10:00:00", txId: "dep-2" },
        { coin: "ETH", amount: "1" }]),
      get_withdraw_history: (kw) => rec("get_withdraw_history", kw, [{ coin: "USDT", amount: "40", applyTime: "2026-10-20 08:00:00", txId: "wd-1" }]),
      get_convert_trade_history: (kw) => rec("get_convert_trade_history", kw, { list: [
        { fromAsset: "USDT", toAsset: "BTC", fromAmount: "25", createTime: 1793500000000, orderId: 77 }] }),
      get_simple_earn_flexible_rewards_history: (kw) => rec("get_simple_earn_flexible_rewards_history", kw, { rows: [
        { asset: "USDT", rewards: "0.12", time: 1793600000000, projectId: "p1" }] }),
      get_user_asset: (kw) => rec("get_user_asset", kw, [
        { asset: "USDT", free: "50", locked: "0" }, { asset: "BTC", free: "0.01", locked: "0.001" },
        { asset: "DEMO", free: "3", locked: "0" }, { asset: "NOPE", free: "1", locked: "0" }, { asset: "ZERO", free: "0", locked: "0" }]),
      get_account: (kw) => rec("get_account", kw, { balances: [{ asset: "USDC", free: "10", locked: "0" }, { asset: "BTC", free: "0", locked: "0" }] }),
      get_all_tickers: (kw) => rec("get_all_tickers", kw, [{ symbol: "BTCUSDT", price: "60000" }, { symbol: "DEMOBTC", price: "0.0001" }]),
    };
  };
}

// ── The world for one test ──

export class World {
  now = FROZEN_NOW;
  web = new FakeWeb();
  llm: LlmClient = new FakeLlm([new Error("no network in tests")]);
  binance = new FakeBinance();
  readonly secrets = new FernetSecretStore(TEST_FERNET_KEY, () => this.now / 1000);
  readonly app = createApp({ ports: () => this.ports(), authorise: async () => true });

  ports(): Ports {
    return {
      // The Python goldens run with the local SystemClock: UTC "now", local date = UTC date.
      clock: new ZonedClock("UTC", () => new Date(this.now)), secrets: this.secrets, http: this.web,
      llm: { complete: (kw) => this.llm.complete(kw) }, rs256: webCryptoRs256, binanceClient: (k, s) => this.binance.factory(k, s),
      resources, sleep: async () => undefined,
    };
  }

  /** The app's Container (start-up done), for tests that call services directly. */
  async container(): Promise<Container> {
    const c = containerFor(env, this.ports());
    await ready(c, env.DB);
    return c;
  }

  tick(ms: number) {
    this.now += ms;
  }

  fakeLlm(script: (Completion | Error)[]): FakeLlm {
    const llm = new FakeLlm(script);
    this.llm = llm;
    return llm;
  }

  request(method: string, url: string, o: { json?: unknown; form?: FormData } = {}): Promise<Response> {
    const init: RequestInit = { method };
    if (o.json !== undefined) {
      init.body = JSON.stringify(o.json);
      init.headers = { "content-type": "application/json" };
    } else if (o.form) init.body = o.form;
    return Promise.resolve(this.app.request(`http://test${url}`, init, env));
  }

  async json(method: string, url: string, json?: unknown) {
    const r = await this.request(method, url, { json });
    return r.json() as Promise<any>;
  }

  async setting(key: string, value: string) {
    const r = await this.request("PUT", `/api/settings/${key}`, { json: { value } });
    if (r.status !== 200) throw new Error(`setting ${key}: ${r.status}`);
  }

  sql<T = Record<string, unknown>>(query: string, ...params: unknown[]): Promise<T[]> {
    return env.DB.prepare(query).bind(...params).all<T>().then((r) => r.results);
  }
}

let migrated = false;

async function migrate() {
  if (!migrated) {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
    migrated = true;
  }
}

async function emptyAll() {
  const tables = (await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations'",
  ).all<{ name: string }>()).results.map((r) => r.name);
  await env.DB.batch(["PRAGMA defer_foreign_keys = true", ...tables.map((t) => `DELETE FROM "${t}"`), "DELETE FROM sqlite_sequence"]
    .map((s) => env.DB.prepare(s)));
}

/** A fresh copy of the demo DB. */
export async function demoWorld(): Promise<World> {
  await migrate();
  await emptyAll();
  const statements = fixture.statements.slice(1);
  for (let i = 0; i < statements.length; i += 400) {
    await env.DB.batch(["PRAGMA defer_foreign_keys = true", ...statements.slice(i, i + 400)].map((s) => env.DB.prepare(s)));
  }
  resetTokenCache();
  resetStartup();
  return new World();
}

/** A fresh, empty database (defaults only, seeded by the app's start-up). */
export async function emptyWorld(): Promise<World> {
  await migrate();
  await emptyAll();
  resetTokenCache();
  resetStartup();
  return new World();
}

export async function asSnapshot(r: Response) {
  const ctype = r.headers.get("content-type") ?? "";
  const body = ctype.startsWith("application/json") ? await r.json() : await r.text();
  return { status: r.status, content_type: ctype, body };
}

/** json.dumps(value, sort_keys=True): the labels the Python write flows record. */
export function pyJson(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return `[${value.map(pyJson).join(", ")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as object).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}: ${pyJson(v)}`).join(", ")}}`;
  }
  return JSON.stringify(value);
}

/** Records (request, status, body) for a sequence of calls, like the Python Flow. */
export class Flow {
  steps: Record<string, unknown>[] = [];
  constructor(readonly w: World, private readonly withJsonLabel = true) {}

  async call(method: string, url: string, json?: unknown) {
    const r = await this.w.request(method, url, { json });
    const ctype = r.headers.get("content-type") ?? "";
    const body = ctype.startsWith("application/json") ? await r.json() : await r.text();
    const label = `${method} ${url}${this.withJsonLabel && json !== undefined ? ` ${pyJson(json)}` : ""}`;
    this.steps.push({ request: label, status: r.status, body });
    return r;
  }

  async upload(url: string, filename: string, data: Uint8Array | string, contentType = "application/json") {
    const form = new FormData();
    form.append("file", new File([data], filename, { type: contentType }));
    const r = await this.w.request("POST", url, { form });
    const ctype = r.headers.get("content-type") ?? "";
    this.steps.push({ request: `POST ${url}`, status: r.status, body: ctype.startsWith("application/json") ? await r.json() : await r.text() });
    return r;
  }
}
