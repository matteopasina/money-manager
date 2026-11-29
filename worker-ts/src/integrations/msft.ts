/** Quantity-based MSFT valuations: Yahoo Finance quote, Frankfurter FX (port of
 * backend/integrations/msft.py). Public requests never include holdings data. */
import type { Container } from "../context";
import { BalanceRepository, type BalanceRow } from "../repositories/balances";
import { pyDumps, pyRound, PyValueError } from "../py";
import type { Integration } from "./base";

export const KEY = "msft_positions";
const QUOTE_URL = "https://query1.finance.yahoo.com/v8/finance/chart/MSFT?interval=1d&range=5d";
const FX_URL = "https://api.frankfurter.dev/v1/latest?";
type Json = Record<string, any>;

function positive(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new PyValueError("Invalid market price or exchange rate");
  return n;
}

/** Python's urlencode (quote_plus): what the Python backend requested. */
export function urlencode(params: Record<string, string | number>): string {
  const q = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`).replace(/%20/g, "+");
  return Object.entries(params).map(([k, v]) => `${q(k)}=${q(String(v))}`).join("&");
}

/** Floats in the stored JSON, so it reads back exactly as the Python backend wrote it. */
const FLOAT_KEYS = new Set(["quantity", "price_usd", "usd_to_base", "amount_base"]);

export class MsftPositions implements Integration {
  readonly id = "msft";
  readonly name = "Microsoft shares";

  constructor(private readonly c: Container) {}

  async positions(): Promise<Record<string, Json>> {
    return JSON.parse(await this.c.settings.get(KEY, "{}"));
  }

  async saveQuantity(accountId: number, quantity: number): Promise<void> {
    const data = await this.positions();
    data[String(accountId)] = { quantity, valuation: null };
    await this.c.settings.set(KEY, pyDumps(data, FLOAT_KEYS));
  }

  private async fetchJson(url: string): Promise<Json> {
    return JSON.parse(new TextDecoder().decode(await this.c.http.read(url, { headers: { "User-Agent": "Mozilla/5.0" }, timeout: 15 })));
  }

  async marketData(currencies: string[]): Promise<[number, string, Record<string, number>, string]> {
    const meta = (await this.fetchJson(QUOTE_URL)).chart.result[0].meta;
    if (meta.symbol !== "MSFT" || meta.currency !== "USD") throw new PyValueError("Unexpected instrument or quote currency");
    const price = positive(meta.regularMarketPrice);
    const quoteTime = new Date(meta.regularMarketTime * 1000);
    const now = this.c.clock.now();
    const age = (now.getTime() - quoteTime.getTime()) / 1000;
    if (!(age >= -300 && age <= 7 * 86400)) throw new PyValueError("MSFT quote is stale or has a future timestamp");
    const rates: Record<string, number> = { USD: 1 };
    let fxDate = quoteTime.toISOString().slice(0, 10);
    const foreign = [...new Set(currencies)].filter((x) => x !== "USD").sort();
    if (foreign.length) {
      const result = await this.fetchJson(FX_URL + urlencode({ base: "USD", symbols: foreign.join(",") }));
      fxDate = result.date;
      const days = Math.round((Date.parse(now.toISOString().slice(0, 10)) - Date.parse(String(fxDate).slice(0, 10))) / 86400_000);
      if (result.base !== "USD" || !(days >= 0 && days <= 7)) throw new PyValueError("Invalid or stale exchange rate");
      for (const cur of foreign) {
        if (!(cur in result.rates)) throw new Error(`'${cur}'`);
        rates[cur] = positive(result.rates[cur]);
      }
    }
    return [price, this.c.clock.iso(quoteTime), rates, fxDate];
  }

  async isConfigured(): Promise<boolean> {
    const active = new Set((await this.c.accounts.all(true)).map((a) => a.id));
    return Object.keys(await this.positions()).some((i) => active.has(Number(i)));
  }

  async sync(): Promise<string> {
    const data = await this.positions();
    const accounts = (await this.c.accounts.all(true)).filter((a) => String(a.id) in data);
    if (!accounts.length) return "No active MSFT positions configured.";
    const base = await this.c.settings.baseCurrency();
    const [price, quotedAt, rates, fxDate] = await this.marketData([base, ...accounts.map((a) => a.currency)]);
    const now = this.c.clock.now();
    const today = this.c.clock.dateIn(now, "Europe/Rome");
    const snapshots: BalanceRow[] = [];
    // All public data is validated before any snapshot is written.
    for (const account of accounts) {
      const position = data[String(account.id)];
      const usd = position.quantity * price;
      const native = pyRound(usd * rates[account.currency], 2);
      const value = pyRound(usd * rates[base], 2);
      snapshots.push([account.id, today, native, value]);
      position.valuation = { price_usd: price, quoted_at: quotedAt, fx_date: fxDate, usd_to_base: rates[base], base_currency: base,
        amount_base: value, updated_at: this.c.clock.iso(now), source: "Yahoo Finance / Frankfurter" };
    }
    await this.c.db.batchMany([BalanceRepository.upsertGroup(snapshots),
      (([sql, p]) => [sql, [p]] as [string, typeof p[]])(await this.c.settings.setStatement(KEY, pyDumps(data, FLOAT_KEYS)))]);
    return `MSFT valuations updated for ${accounts.length} accounts.`;
  }
}
