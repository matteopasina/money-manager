/** test_golden_scheduler: due logic, interval parsing, disabled auto-sync,
 * per-integration error isolation, one-at-a-time run-now and the cron limit. */
import { describe, expect, it } from "vitest";
import { containerFor } from "../src/app";
import { demoWorld, type World } from "./demo";
import { EB, ebTx, FLEX_STATEMENT, flexOk, IB_GET, IB_SEND, redactToken, testPrivateKey } from "./integrations";
import { expectSnapshot, snapshot } from "./snapshots";

const YAHOO = "https://query1.finance.yahoo.com/v8/finance/chart/MSFT";
const FX = "https://api.frankfurter.dev/v1/latest";

async function configureEverything(w: World, key: string) {
  const settings: Record<string, string> = {
    auto_sync_enabled: "true", auto_sync_interval_hours: "24",
    ib_token: "test-token", ib_transactions_query_id: "111", ib_nav_query_id: "222", ib_account_id: "4",
    binance_api_key: "test-key", binance_api_secret: "test-secret", binance_account_id: "5",
    enablebanking_application_id: "test-app-id", enablebanking_private_key: key,
    revolut_eb_account_uid: "uid-rev", revolut_account_id: "3", bbva_eb_account_uid: "uid-bbva", bbva_account_id: "1",
  };
  for (const [k, v] of Object.entries(settings)) await w.setting(k, v);
  expect((await w.request("PUT", "/api/stock-positions/4", { json: { quantity: 2 } })).status).toBe(200);
}

function answerEverything(w: World, o: { bbvaFail?: boolean; binanceFail?: boolean } = {}) {
  const web = w.web.reset();
  web.add("GET", IB_SEND, { text: flexOk() }).add("GET", IB_GET, { text: FLEX_STATEMENT });
  web.add("GET", `${EB}/accounts/uid-rev/transactions`, { json: { transactions: [ebTx("9.99", "DBIT", "2026-11-12", { ref: "R1" })] } });
  web.add("GET", `${EB}/accounts/uid-rev/balances`, { json: { balances: [{ balance_type: "CLBD", balance_amount: { amount: "-120.5", currency: "EUR" } }] } });
  if (o.bbvaFail) web.add("GET", `${EB}/accounts/uid-bbva/transactions`, { status: 401, json: { error: "EXPIRED_SESSION", message: "Expired" } });
  else web.add("GET", `${EB}/accounts/uid-bbva/transactions`, { json: { transactions: [] } });
  web.add("GET", `${EB}/accounts/uid-bbva/balances`, { json: { balances: [{ balance_type: "CLBD", balance_amount: { amount: "5000", currency: "EUR" } }] } });
  web.add("GET", YAHOO, { json: { chart: { result: [{ meta: { symbol: "MSFT", currency: "USD", regularMarketPrice: 410.0, regularMarketTime: 1794690000 } }] } } });
  web.add("GET", FX, { json: { base: "USD", date: "2026-11-14", rates: { EUR: 0.86 } } });
  w.binance.fail = o.binanceFail ? new Set(["get_all_tickers"]) : new Set();
}

const syncLog = async (w: World) =>
  (await w.sql<any>("SELECT integration, status, message, ran_at FROM sync_log ORDER BY id")).map((r) => [r.integration, r.status, r.message, r.ran_at]);

describe("scheduler", () => {
  it("run_now_mixed", async () => {
    const w = await demoWorld();
    await configureEverything(w, await testPrivateKey());
    answerEverything(w, { bbvaFail: true, binanceFail: true });
    const run = await w.json("POST", "/api/sync/run-now");
    expectSnapshot("scheduler", "run_now_mixed", { run, sync_log: await syncLog(w), calls: redactToken(w.web.calls) });
  });

  it("due_logic", async () => {
    const w = await demoWorld();
    const { env } = await import("cloudflare:test");
    const s = containerFor(env, w.ports()).sync;
    await configureEverything(w, await testPrivateKey());
    const steps: Record<string, unknown> = {};
    answerEverything(w);
    steps.first_run_all_due = await s.runAll();
    steps.immediately_after_up_to_date = await s.runAll();
    w.tick((23 * 60 + 59) * 60_000);
    steps.status_before_interval = await w.json("GET", "/api/sync/status");
    w.tick(60_000);
    steps.status_at_interval = await w.json("GET", "/api/sync/status");
    await w.request("PUT", "/api/sync/settings", { json: { enabled: false, interval_hours: 24 } });
    steps.disabled_skips_due = await s.runAll();
    steps.disabled_but_forced = await s.runAll(true);
    await w.setting("auto_sync_enabled", "true");
    for (const raw of ["abc", "0.25", "2"]) {
      await w.setting("auto_sync_interval_hours", raw);
      w.tick(90 * 60_000);
      steps[`interval_${raw}`] = (await s.runAll()).map((r) => r.result);
    }
    await w.setting("ib_account_id", "x4");
    await w.setting("revolut_eb_account_uid", "  ");
    await w.request("PATCH", "/api/accounts/4", { json: { active: false } });
    steps.partly_unconfigured = await s.runAll(true);
    steps.sync_log = await syncLog(w);
    expectSnapshot("scheduler", "due_logic", steps);
  });

  it("run-now one integration at a time matches all at once", async () => {
    const w = await demoWorld();
    const expected = snapshot("scheduler", "run_now_mixed");
    await configureEverything(w, await testPrivateKey());
    answerEverything(w, { bbvaFail: true, binanceFail: true });
    let results: unknown[] = [];
    let last: any;
    for (const id of ["ib", "binance", "revolut", "bbva", "msft"]) {
      last = await w.json("POST", `/api/sync/run-now?integration=${id}`);
      results = [...results, ...last.results];
    }
    expect(JSON.parse(JSON.stringify(results))).toEqual(expected.run.results);
    const { results: _r, ...rest } = last;
    const { results: _e, ...expectedRest } = expected.run;
    expect(rest).toEqual(expectedRest);
    expect(await syncLog(w)).toEqual(expected.sync_log);
    expect((await w.request("POST", "/api/sync/run-now?integration=nope")).status).toBe(404);
  });

  it("cron syncs one due integration per run", async () => {
    const w = await demoWorld();
    const { env } = await import("cloudflare:test");
    const s = containerFor(env, w.ports()).sync;
    await configureEverything(w, await testPrivateKey());
    answerEverything(w);
    const order = [];
    for (let i = 0; i < 6; i++) order.push((await s.runAll(false, { limit: 1 })).filter((r) => ["success", "error"].includes(r.result)).map((r) => r.id));
    expect(order).toEqual([["ib"], ["binance"], ["revolut"], ["bbva"], ["msft"], []]);
  });
});
