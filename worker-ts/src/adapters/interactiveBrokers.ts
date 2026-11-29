/** IB Flex XML statements → transactions and NAV balances (port of backend/adapters/interactive_brokers.py). */
import { toFloat } from "../integrations/enableBanking";
import { iter, parseXml, type XmlElement } from "../xml";
import { type Adapter, type Bal, strptimeYmd, type Txn, txn } from "./base";

/** '20240101' and '20240101;093000'. */
const ibDate = (s: string): string => strptimeYmd(s.slice(0, 8));
const attr = (el: XmlElement, k: string, d: string | number = ""): string | number => (k in el.attrs ? el.attrs[k] : d);
const xmlOf = (data: Uint8Array) => parseXml(new TextDecoder().decode(data));

const detect = async (data: Uint8Array) => {
  try {
    return xmlOf(data).tag === "FlexQueryResponse";
  } catch {
    return false;
  }
};

export const IBTransactionsAdapter: Adapter = {
  NAME: "Interactive Brokers (Transactions)",
  FILE_TYPES: ["xml"],
  IMPORTS: "transactions",
  async parse({ data, accountId, accountCurrency, getRate, categorise }) {
    const root = xmlOf(data);
    const out: Txn[] = [];
    for (const ct of iter(root, "CashTransaction")) {
      try {
        const amount = toFloat(attr(ct, "amount", 0));
        if (amount === 0) continue;
        const rate = await getRate(String(attr(ct, "currency", accountCurrency)));
        const desc = String(attr(ct, "description"));
        const ref = String(attr(ct, "type"));
        const date = ibDate(String(attr(ct, "dateTime")));
        out.push(txn({ account_id: accountId, date, description: desc, amount, amount_base: amount * rate,
          reference: ref, category: categorise ? categorise(desc, ref) : null }));
      } catch (err) {
        console.warn(`IB: skipping CashTransaction row: ${(err as Error).message}`);
      }
    }
    for (const tr of iter(root, "Trade")) {
      try {
        const net = toFloat(attr(tr, "netCash", 0));
        if (net === 0) continue;
        const rate = await getRate(String(attr(tr, "currency", accountCurrency)));
        const symbol = String(attr(tr, "symbol"));
        const desc = `${attr(tr, "buySell")} ${attr(tr, "quantity")} ${symbol} @ ${attr(tr, "tradePrice")}`;
        const date = ibDate(String(attr(tr, "tradeDate")));
        // A trade is identified structurally: merchant rules must never turn a purchase into spending.
        out.push(txn({ account_id: accountId, date, description: desc, amount: net, amount_base: net * rate, reference: symbol, category: "Trade" }));
      } catch (err) {
        console.warn(`IB: skipping Trade row: ${(err as Error).message}`);
      }
    }
    return out;
  },
  detect,
};

export const IBBalancesAdapter: Adapter = {
  NAME: "Interactive Brokers (NAV)",
  FILE_TYPES: ["xml"],
  IMPORTS: "balances",
  async parse({ data, accountId, accountCurrency, getRate }) {
    const root = xmlOf(data);
    let balances: Bal[] = [];
    const add = (el: XmlElement, amountAttr: string) => {
      try {
        const total = toFloat(attr(el, amountAttr, 0));
        const date = String(attr(el, "reportDate"));
        if (!date || total === 0) return;
        balances.push({ account_id: accountId, date: ibDate(date), amount_native: total, amount_base: total });
      } catch (err) {
        console.warn(`IB NAV: skipping ${el.tag} row: ${(err as Error).message}`);
      }
    };
    for (const tag of ["EquitySummaryByReportDateInBase", "NetAssetValue"]) for (const el of iter(root, tag)) add(el, "total");
    for (const el of iter(root, "ChangeInNAV")) add(el, "endingNAV");
    const seen = new Set<string>();
    balances = balances.filter((b) => (seen.has(b.date) ? false : (seen.add(b.date), true)));
    if (!balances.length) {   // last resort: sum open positions
      const byDate = new Map<string, number>();
      for (const pos of iter(root, "OpenPosition")) {
        try {
          const date = ibDate(String(attr(pos, "reportDate")));
          const value = toFloat(attr(pos, "positionValue", 0));
          byDate.set(date, (byDate.get(date) ?? 0) + value);
        } catch {
          // unreadable position: skipped
        }
      }
      for (const [date, total] of [...byDate.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
        const rate = await getRate(accountCurrency);
        balances.push({ account_id: accountId, date, amount_native: total, amount_base: total * rate });
      }
    }
    return balances;
  },
  detect,
};
