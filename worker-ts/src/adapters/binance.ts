/** Binance JSON exports and the API's history lists → transactions (port of backend/adapters/binance.py). */
import { toFloat } from "../integrations/enableBanking";
import { floatRepr } from "../py";
import { type Adapter, type Bal, type Categorise, type GetRate, type Txn, txn } from "./base";

export const STABLECOINS = new Set(["USDT", "USDC", "BUSD", "DAI", "FDUSD", "TUSD", "USDP"]);
type Json = Record<string, any>;

const pyInt = (v: unknown): number => {
  if (typeof v === "number") return Math.trunc(v);
  if (typeof v === "string" && /^\s*[-+]?\d+\s*$/.test(v)) return Number(v);
  throw new Error(`invalid literal for int() with base 10: '${v}'`);
};

/** A Binance timestamp (ms int, numeric string, or datetime string) → YYYY-MM-DD. */
function msToDate(ts: unknown): string {
  if (typeof ts === "string") {
    for (const re of [/^(\d{4})-(\d{2})-(\d{2}) \d{2}:\d{2}:\d{2}$/, /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}$/, /^(\d{4})-(\d{2})-(\d{2})$/]) {
      if (re.test(ts)) return ts.slice(0, 10);
    }
    ts = pyInt(ts);
  }
  return new Date(pyInt(ts)).toISOString().slice(0, 10);
}

type Mapper = (rows: Json[], accountId: number, getRate: GetRate, categorise?: Categorise) => Promise<Txn[]>;

function mapper(label: string, amountOf: (r: Json) => unknown, assetKey: string, timeOf: (r: Json) => unknown,
                describe: (r: Json, amount: number, asset: string) => string, refKey: string, sign = 1): Mapper {
  return async (rows, accountId, getRate, categorise) => {
    const out: Txn[] = [];
    for (const row of rows) {
      try {
        const amount = toFloat(amountOf(row));
        if (amount === 0) continue;
        const asset = g(row, assetKey, "");
        const date = msToDate(timeOf(row));
        const desc = describe(row, amount, asset);
        const ref = g(row, refKey, "");
        const rate = await getRate(asset);
        out.push(txn({ account_id: accountId, date, description: desc, amount: sign * amount, amount_base: sign * amount * rate,
          reference: ref, category: categorise ? categorise(desc, ref) : null }));
      } catch (err) {
        console.warn(`Binance: skipping ${label} row: ${(err as Error).message}`);
      }
    }
    return out;
  };
}

/** dict.get(k, default): a key present with null stays null. */
export const g = (r: Json, k: string, d: unknown = null): any => (r !== null && typeof r === "object" && k in r ? r[k] : d);

const need = (r: Json, k: string) => {
  if (!(k in r)) throw new Error(`'${k}'`);
  return r[k];
};

export const mapDeposits = mapper("deposit", (r) => g(r, "amount", 0), "coin", (r) => need(r, "insertTime"), (_r, _a, coin) => `Deposit ${coin}`, "txId");
export const mapWithdrawals = mapper("withdrawal", (r) => g(r, "amount", 0), "coin", (r) => g(r, "applyTime", g(r, "completeTime", 0)),
  (_r, _a, coin) => `Withdrawal ${coin}`, "txId", -1);
export const mapConverts = mapper("convert", (r) => g(r, "fromAmount", 0), "fromAsset", (r) => need(r, "createTime"),
  (r, amount, asset) => `Convert ${floatRepr(amount)} ${asset} → ${g(r, "toAsset", "")}`, "orderId", -1);
export const mapRewards = mapper("reward", (r) => g(r, "rewards", g(r, "amount", 0)), "asset", (r) => g(r, "time", g(r, "createTime", 0)),
  (_r, _a, asset) => `Earn reward ${asset}`, "projectId");

const json = (data: Uint8Array): Json => JSON.parse(new TextDecoder().decode(data));

export const BinanceTransactionsAdapter: Adapter = {
  NAME: "Binance (Transactions)",
  FILE_TYPES: ["json"],
  IMPORTS: "transactions",
  async parse({ data, accountId, getRate, categorise }) {
    const d = json(data);
    return [
      ...await mapDeposits(g(d, "deposits", []), accountId, getRate, categorise),
      ...await mapWithdrawals(g(d, "withdrawals", []), accountId, getRate, categorise),
      ...await mapConverts(g(d, "converts", []), accountId, getRate, categorise),
      ...await mapRewards(g(d, "rewards", []), accountId, getRate, categorise),
    ];
  },
  async detect(data) {
    try {
      const d = json(data);
      return ["deposits", "withdrawals", "converts", "rewards"].some((k) => typeof d === "object" && d !== null && k in d);
    } catch {
      return false;
    }
  },
};

export function binancePortfolioAdapter(today: () => string): Adapter {
  return {
    NAME: "Binance (Portfolio)",
    FILE_TYPES: ["json"],
    IMPORTS: "balances",
    async parse({ data, accountId, getRate }) {
      const d = json(data);
      const total = toFloat(g(d, "total_usdt", 0));
      const date = "date" in d ? d.date : today();
      const rate = await getRate("USDT");
      return [{ account_id: accountId, date, amount_native: total, amount_base: total * rate } satisfies Bal];
    },
    async detect(data) {
      try {
        const d = json(data);
        return typeof d === "object" && d !== null && "total_usdt" in d && "date" in d;
      } catch {
        return false;
      }
    },
  };
}
