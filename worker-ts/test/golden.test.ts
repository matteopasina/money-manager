/** The Python backend's golden snapshots (backend/tests/snapshots/), replayed
 * against the TypeScript Worker: same status, same body. A route is "ported"
 * once it is listed here and passes. */
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { asSnapshot, call, loadDemo, pyJson } from "./demo";

const READ = import.meta.glob("../../backend/tests/snapshots/api_read/*.json", { eager: true, import: "default" });
const WRITE = import.meta.glob("../../backend/tests/snapshots/api_write/*.json", { eager: true, import: "default" });
const snap = (group: Record<string, unknown>, dir: string, name: string) => {
  const value = group[`../../backend/tests/snapshots/${dir}/${name}.json`];
  if (value === undefined) throw new Error(`no snapshot ${dir}/${name}`);
  return value;
};

/** The subset of test_golden_api_read.DEMO_GETS served by the TS Worker so far. */
const PORTED_GETS: Record<string, string> = {
  accounts: "/api/accounts",
  accounts_active: "/api/accounts?active_only=true",
  fx_rates: "/api/accounts/fx-rates",
  balances: "/api/balances",
  transactions: "/api/transactions",
  transactions_account: "/api/transactions?account_id=1",
  transactions_range: "/api/transactions?start=2026-09-01&end=2026-09-30",
  transactions_account_range: "/api/transactions?account_id=3&start=2026-10-01&end=2026-11-15",
  transactions_empty: "/api/transactions?start=2030-01-01",
  monthly_spend: "/api/transactions/monthly-spend",
  monthly_spend_3: "/api/transactions/monthly-spend?months=3",
  monthly_spend_120: "/api/transactions/monthly-spend?months=120",
  monthly_spend_invalid: "/api/transactions/monthly-spend?months=0",
  avg_income: "/api/transactions/avg-income",
  categories: "/api/categories",
  rules: "/api/categories/rules",
  settings: "/api/settings",
};

describe("api_read", () => {
  beforeAll(loadDemo);
  for (const [name, url] of Object.entries(PORTED_GETS)) {
    it(name, async () => {
      expect(await asSnapshot(await call("GET", url))).toEqual(snap(READ, "api_read", name));
    });
  }
});

type Step = [method: string, url: string, json?: unknown];

/** test_golden_api_write flows: each request in order, on a fresh demo DB. */
const FLOWS: Record<string, Step[]> = {
  accounts_and_fx: [
    ["POST", "/api/accounts", { name: "Nuovo Demo", currency: "chf", account_type: "liquid" }],
    ["POST", "/api/accounts", { name: "Nuovo Demo" }],
    ["POST", "/api/accounts", { name: "   " }],
    ["POST", "/api/accounts", { name: "Altro Demo", currency: " " }],
    ["POST", "/api/accounts", {}],
    ["PATCH", "/api/accounts/7", { name: "Rinominato Demo", active: false }],
    ["PATCH", "/api/accounts/7", { currency: "eur", account_type: null }],
    ["PATCH", "/api/accounts/999", { name: "X" }],
    ["GET", "/api/accounts"],
    ["GET", "/api/accounts?active_only=true"],
    ["PUT", "/api/accounts/fx-rates/chf", { rate: 1.07 }],
    ["PUT", "/api/accounts/fx-rates/USD", { rate: 0.95 }],
    ["PUT", "/api/accounts/fx-rates/GBP", { rate: 0 }],
    ["PUT", "/api/accounts/fx-rates/GBP", { rate: -1 }],
    ["GET", "/api/accounts/fx-rates"],
  ],
  balances: [
    ["POST", "/api/balances", { account_id: 1, date: "2026-11-15", amount_native: 5000.5, amount_base: 5000.5 }],
    ["POST", "/api/balances", { account_id: 1, date: "2026-11-15", amount_native: 5100, amount_base: 5100 }],
    ["POST", "/api/balances/batch", [
      { account_id: 2, date: "2026-11-01", amount_native: 1, amount_base: 1 },
      { account_id: 5, date: "2026-11-01", amount_native: 100, amount_base: 92 },
    ]],
    ["POST", "/api/balances/batch", []],
    ["POST", "/api/balances", { account_id: 1, date: "2026-11-15" }],
    ["PUT", "/api/balances/1", { amount_native: 1.5, amount_base: 1.25 }],
    ["PUT", "/api/balances/99999", { amount_native: 1, amount_base: 1 }],
    ["DELETE", "/api/balances/2"],
    ["DELETE", "/api/balances/99999"],
    ["GET", "/api/balances"],
  ],
  transaction_category: [
    ["PATCH", "/api/transactions/1/category", { category: "Food" }],
    ["PATCH", "/api/transactions/2/category", { category: "" }],
    ["PATCH", "/api/transactions/3/category", { category: null }],
    ["PATCH", "/api/transactions/4/category", {}],
    ["PATCH", "/api/transactions/99999/category", { category: "Food" }],
    ["GET", "/api/transactions?start=2025-11-01&end=2025-11-30"],
  ],
};

describe("api_write", () => {
  beforeEach(loadDemo);
  for (const [name, steps] of Object.entries(FLOWS)) {
    it(name, async () => {
      const out = [];
      for (const [method, url, json] of steps) {
        const r = await asSnapshot(await call(method, url, json));
        out.push({ request: `${method} ${url}${json === undefined ? "" : ` ${pyJson(json)}`}`, status: r.status, body: r.body });
      }
      expect(out).toEqual(snap(WRITE, "api_write", name));
    });
  }
});
