/** Binance: deposits, withdrawals, converts and Earn rewards of the last 90
 * days, plus a portfolio snapshot valued in USDT (port of backend/integrations/binance.py). */
import { g, mapConverts, mapDeposits, mapRewards, mapWithdrawals, STABLECOINS } from "../adapters/binance";
import { categorise } from "../categoriser";
import type { Clock } from "../clock";
import type { Container } from "../context";
import { IntegrationError } from "../errors";
import type { HttpClient } from "../http";
import { accountOrError, accountSetting, type Integration, intSetting } from "./base";
import { toFloat } from "./enableBanking";
import { urlencode } from "./msft";

type Json = any;

/** The python-binance Client methods the integration calls. */
export interface BinanceClient {
  get_deposit_history(params: Json): Promise<Json>;
  get_withdraw_history(params: Json): Promise<Json>;
  get_convert_trade_history(params: Json): Promise<Json>;
  get_simple_earn_flexible_rewards_history(params: Json): Promise<Json>;
  get_user_asset(params: Json): Promise<Json>;
  get_account(params: Json): Promise<Json>;
  get_all_tickers(params: Json): Promise<Json>;
}

export type BinanceClientFactory = (key: string, secret: string) => BinanceClient;

export class BinanceIntegration implements Integration {
  readonly id = "binance";
  readonly name = "Binance";

  constructor(private readonly c: Container) {}

  private async client(): Promise<BinanceClient> {
    const key = (await this.c.settings.get("binance_api_key", "")).trim();
    const secret = (await this.c.settings.get("binance_api_secret", "")).trim();
    if (!key || !secret) throw new IntegrationError(400, "Set Binance API key and secret in Settings first");
    return this.c.binanceClient(key, secret);
  }

  /** client.method(params), or null if it fails. */
  private static async safe(client: BinanceClient, method: keyof BinanceClient, params: Json): Promise<Json> {
    try {
      return await client[method](params);
    } catch (err) {
      console.warn(`Binance API ${method} failed: ${(err as Error).message}`);
      return null;
    }
  }

  async syncTransactions(accountId: number) {
    const client = await this.client();
    await accountOrError(this.c, accountId);   // 400 for an unknown account, before any API call
    const ts = this.c.clock.now().getTime() / 1000;
    const since = Math.trunc((ts - 90 * 86400) * 1000);
    const now = Math.trunc(ts * 1000);
    const S = BinanceIntegration.safe;
    const deposits = (await S(client, "get_deposit_history", { startTime: since })) || [];
    const withdrawals = (await S(client, "get_withdraw_history", { startTime: since })) || [];
    const converts = g((await S(client, "get_convert_trade_history", { startTime: since, endTime: now })) || {}, "list", []);
    const rewards = g((await S(client, "get_simple_earn_flexible_rewards_history", { startTime: since })) || {}, "rows", []);
    const rules = await this.c.categories.rules();
    const rate = (cur: string) => this.c.fx.rate(cur);
    const cat = (d: string, r: string) => categorise(d, r, rules);
    const txns = [
      ...await mapDeposits(deposits, accountId, rate, cat), ...await mapWithdrawals(withdrawals, accountId, rate, cat),
      ...await mapConverts(converts, accountId, rate, cat), ...await mapRewards(rewards, accountId, rate, cat),
    ];
    const [inserted, skipped] = await this.c.transactions.insert(txns);
    return { inserted, skipped };
  }

  async syncPortfolio(accountId: number) {
    const client = await this.client();
    await accountOrError(this.c, accountId);
    // Non-zero balances: getUserAsset first, the account endpoint as fallback.
    let assets = await BinanceIntegration.safe(client, "get_user_asset", { needBtcValuation: false });
    if (assets === null) {
      assets = (g(await client.get_account({}), "balances", []) as Json[])
        .filter((b) => toFloat(g(b, "free", 0)) + toFloat(g(b, "locked", 0)) > 0);
    }
    const tickers = new Map<string, number>(((await client.get_all_tickers({})) as Json[]).map((t) => [t.symbol, toFloat(t.price)]));
    const btcUsdt = tickers.get("BTCUSDT") ?? 0;
    let total = 0;
    for (const asset of assets as Json[]) {
      const coin = g(asset, "asset", "");
      const qty = toFloat(g(asset, "free", 0)) + toFloat(g(asset, "locked", 0));
      if (qty === 0) continue;
      if (STABLECOINS.has(coin)) total += qty;
      else if (tickers.has(`${coin}USDT`)) total += qty * tickers.get(`${coin}USDT`)!;
      else if (tickers.has(`${coin}BTC`) && btcUsdt) total += qty * tickers.get(`${coin}BTC`)! * btcUsdt;
      else console.warn(`Binance: cannot price ${coin}, skipping`);
    }
    const today = this.c.clock.now().toISOString().slice(0, 10);
    const inserted = await this.c.balances.upsert([[accountId, today, total, total * (await this.c.fx.rate("USDT"))]]);
    return { inserted, skipped: 0 };
  }

  async isConfigured(): Promise<boolean> {
    return Boolean((await this.c.settings.get("binance_api_key", "")).trim()
      && (await this.c.settings.get("binance_api_secret", "")).trim()
      && (await intSetting(this.c, "binance_account_id")));
  }

  async sync(): Promise<string> {
    const accountId = await accountSetting(this.c, "binance_account_id");
    const t = await this.syncTransactions(accountId);
    const p = await this.syncPortfolio(accountId);
    return `Transactions: ${t.inserted} new. Portfolio: ${p.inserted} snapshot.`;
  }
}

const API = "https://api.binance.com";

/** Signed REST requests for those methods (endpoints and signing follow python-binance 1.0.29). */
export class BinanceRestClient implements BinanceClient {
  constructor(private readonly http: HttpClient, private readonly clock: Clock, private readonly key: string, private readonly secret: string) {}

  private async call(method: "GET" | "POST", path: string, params: Json = {}, signed = true): Promise<Json> {
    const query: Record<string, string | number> = {};
    for (const [k, v] of Object.entries(params ?? {})) query[k] = typeof v === "boolean" ? (v ? "True" : "False") : v as string | number;
    if (signed) {
      query.timestamp = Math.trunc(this.clock.now().getTime());
      const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(this.secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(urlencode(query))));
      query.signature = [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
    }
    const url = Object.keys(query).length ? `${API}${path}?${urlencode(query)}` : `${API}${path}`;
    const headers: Record<string, string> = signed ? { "X-MBX-APIKEY": this.key } : {};
    const r = method === "POST" ? await this.http.post(url, { headers, timeout: 15 }) : await this.http.get(url, { headers, timeout: 15 });
    if (!r.is_success) {
      let msg = "";
      try {
        msg = (r.json() as Json)?.msg ?? "";
      } catch {
        msg = "";
      }
      throw new Error(`APIError(code=${r.status_code}): ${msg || "request failed"}`);
    }
    return r.json();
  }

  get_deposit_history(p: Json) { return this.call("GET", "/sapi/v1/capital/deposit/hisrec", p); }
  get_withdraw_history(p: Json) { return this.call("GET", "/sapi/v1/capital/withdraw/history", p); }
  get_convert_trade_history(p: Json) { return this.call("GET", "/sapi/v1/convert/tradeFlow", p); }
  get_simple_earn_flexible_rewards_history(p: Json) { return this.call("GET", "/sapi/v1/simple-earn/flexible/history/rewardsRecord", p); }
  get_user_asset(p: Json) { return this.call("POST", "/sapi/v3/asset/getUserAsset", p); }
  get_account(p: Json) { return this.call("GET", "/api/v3/account", p); }
  get_all_tickers(p: Json) { return this.call("GET", "/api/v3/ticker/price", p, false); }
}
