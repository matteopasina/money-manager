/** Every file adapter, by name (port of backend/adapters/__init__.REGISTRY:
 * same names, same order as Python's module discovery). */
import { AmericanExpressAdapter } from "./americanExpress";
import type { Adapter } from "./base";
import { BBVAAdapter } from "./bbva";
import { binancePortfolioAdapter, BinanceTransactionsAdapter } from "./binance";
import { IBBalancesAdapter, IBTransactionsAdapter } from "./interactiveBrokers";
import { SnapshotCSVAdapter } from "./snapshotCsv";

export function registry(today: () => string): Map<string, Adapter> {
  const list = [AmericanExpressAdapter, BBVAAdapter, binancePortfolioAdapter(today), BinanceTransactionsAdapter,
    IBBalancesAdapter, IBTransactionsAdapter, SnapshotCSVAdapter];
  return new Map(list.map((a) => [a.NAME, a]));
}
