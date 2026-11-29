/** test_golden_integrations: Enable Banking (BBVA, Revolut), Binance and IB
 * Flex without the network. Payloads are invented; credentials are throwaway. */
import { describe, it } from "vitest";
import { demoWorld, Flow } from "./demo";
import { dbState, EB, ebTx, FLEX_POSITIONS_ONLY, FLEX_STATEMENT, flexError, flexOk, IB_GET, IB_SEND, maxTxId, redactToken, testPrivateKey } from "./integrations";
import { expectSnapshot } from "./snapshots";

describe("integrations", () => {
  for (const bank of ["bbva", "revolut"]) {
    it(`enable_banking_${bank}`, async () => {
      const w = await demoWorld();
      const since = await maxTxId(w);
      const f = new Flow(w, false);
      const web = w.web;
      const key = await testPrivateKey();
      await f.call("POST", `/api/${bank}/connect`);
      await f.call("POST", `/api/${bank}/sync/transactions?account_id=1`);
      await w.setting("enablebanking_application_id", "test-app-id");
      await w.setting("enablebanking_private_key", "not a pem key");
      web.add("GET", `${EB}/aspsps`, { json: {} });
      await f.call("GET", `/api/${bank}/aspsps`);
      await w.setting("enablebanking_private_key", key);
      web.reset().add("GET", `${EB}/aspsps`, { json: { aspsps: [{ name: "BBVA", country: "IT" }, { name: "Revolut", country: "LT" }, { name: "Banca Demo", country: "IT" }] } });
      await f.call("GET", `/api/${bank}/aspsps`);
      await f.call("GET", `/api/${bank}/aspsps?country=it&search=demo`);
      await f.call("POST", `/api/${bank}/connect`);
      await w.setting(`${bank}_eb_aspsp_name`, "Banca Demo");
      await w.setting(`${bank}_eb_aspsp_country`, "IT");
      web.add("POST", `${EB}/auth`, { json: { url: "https://auth.example.test/start" } });
      await f.call("POST", `/api/${bank}/connect`);
      await f.call("POST", `/api/${bank}/connect?redirect_uri=https://localhost:5174/connections`);
      web.add("POST", `${EB}/sessions`, { json: { session_id: "sess-demo", accounts: [{ uid: "uid-demo-1", name: "Conto Demo", currency: "EUR" }, { uid: "uid-demo-2" }] } });
      await f.call("POST", `/api/${bank}/exchange-code?code=code-demo`);
      web.add("GET", `${EB}/sessions/sess-demo`, { json: { status: "AUTHORIZED", access: { valid_until: "2027-05-01T00:00:00Z" }, accounts: ["a", "b"] } });
      await f.call("GET", `/api/${bank}/link-status`);
      web.reset().add("GET", `${EB}/sessions/sess-demo`, { json: { status: "EXPIRED" } });
      await f.call("GET", `/api/${bank}/link-status`);
      web.reset().add("GET", `${EB}/sessions/sess-demo`, { json: { status: "PENDING" } });
      await f.call("GET", `/api/${bank}/link-status`);
      web.reset().add("GET", `${EB}/sessions/sess-demo`, { status: 401, json: { error: "EXPIRED_SESSION", message: "Session expired" } });
      await f.call("GET", `/api/${bank}/link-status`);
      web.reset().add("GET", `${EB}/sessions/sess-demo`, { status: 503, text: "not json" });
      await f.call("GET", `/api/${bank}/link-status`);
      await w.setting(`${bank}_eb_tx_date_from`, "2026-10-01");
      web.reset();
      web.add("GET", `${EB}/accounts/uid-demo-1/transactions`, { json: { transactions: [
        ebTx("12.50", "DBIT", "2026-11-10", { info: ["SUPERMERCATO DEMO", "MILANO"], ref: "E1", valueDate: "2026-11-09" }),
        ebTx("2650", "CRDT", "2026-10-27", { info: ["STIPENDIO AZIENDA DEMO"], ref: "E2" }),
        ebTx("0", "DBIT", "2026-10-20")], continuation_key: "page-2" } });
      web.add("GET", `${EB}/accounts/uid-demo-1/transactions`, { json: { transactions: [
        ebTx("20", "DBIT", "2026-10-15", { currency: "USD", info: [], ref: null }),
        { transaction_amount: { amount: "not-a-number" } },
        { transaction_amount: { amount: "5", currency: "EUR" }, credit_debit_indicator: "DBIT", transaction_date: "2026-10-12T10:00:00",
          transaction_id: "TID-9", remittance_information: null }] } });
      await f.call("POST", `/api/${bank}/sync/transactions?account_id=1`);
      await f.call("POST", `/api/${bank}/sync/transactions?account_id=1&days=91`);
      await f.call("POST", `/api/${bank}/sync/transactions?account_id=999`);
      web.add("GET", `${EB}/accounts/uid-demo-1/balances`, { json: { balances: [
        { balance_type: "ITAV", balance_amount: { amount: "1.00", currency: "EUR" } },
        { balance_type: "CLBD", balance_amount: { amount: "4321.09", currency: "EUR" } }] } });
      await f.call("POST", `/api/${bank}/sync/balances?account_id=1`);
      web.add("GET", `${EB}/accounts/uid-demo-1/balances`, { json: { balances: [{ balance_type: "XPCD", balance_amount: { amount: "100", currency: "USD" } }] } });
      await f.call("POST", `/api/${bank}/sync/balances?account_id=5`);
      web.add("GET", `${EB}/accounts/uid-demo-1/balances`, { json: { balances: [] } });
      await f.call("POST", `/api/${bank}/sync/balances?account_id=1`);
      web.reset().add("GET", `${EB}/accounts/uid-demo-1/transactions`, { json: { transactions: [], continuation_key: "k" } });
      await f.call("POST", `/api/${bank}/sync/transactions?account_id=1`);
      web.reset().add("GET", `${EB}/accounts`, { error: "offline" });
      await f.call("POST", `/api/${bank}/sync/balances?account_id=1`);
      web.reset().add("POST", `${EB}/sessions`, { error: "offline" });
      await f.call("POST", `/api/${bank}/exchange-code?code=again`);
      web.reset().add("POST", `${EB}/sessions`, { status: 400, json: { message: "Code already used" } });
      await f.call("POST", `/api/${bank}/exchange-code?code=again`);
      await w.setting(`${bank}_eb_tx_date_from`, "2027-01-01");
      web.reset().add("GET", `${EB}/accounts/uid-demo-1/transactions`, { json: { transactions: [] } });
      await f.call("POST", `/api/${bank}/sync/transactions?account_id=1`);
      await w.setting(`${bank}_eb_account_uid`, "");
      await f.call("POST", `/api/${bank}/sync/transactions?account_id=1`);
      await f.call("POST", `/api/${bank}/sync/balances?account_id=1`);
      expectSnapshot("integrations", `enable_banking_${bank}`, { steps: f.steps, calls: web.calls, db: await dbState(w, since) });
    });
  }

  it("binance", async () => {
    const w = await demoWorld();
    const since = await maxTxId(w);
    const f = new Flow(w, false);
    await f.call("POST", "/api/binance/sync/transactions?account_id=5");
    await w.setting("binance_api_key", "test-key");
    await w.setting("binance_api_secret", "test-secret");
    await f.call("POST", "/api/binance/sync/transactions?account_id=999");
    await f.call("POST", "/api/binance/sync/transactions?account_id=5");
    await f.call("POST", "/api/binance/sync/transactions?account_id=5");
    await f.call("POST", "/api/binance/sync/portfolio?account_id=5");
    w.binance.fail = new Set(["get_user_asset", "get_convert_trade_history"]);
    await f.call("POST", "/api/binance/sync/portfolio?account_id=5");
    await f.call("POST", "/api/binance/sync/transactions?account_id=5");
    expectSnapshot("integrations", "binance", { steps: f.steps, calls: w.binance.calls, db: await dbState(w, since, 5) });
  });

  it("ib_flex", async () => {
    const w = await demoWorld();
    const since = await maxTxId(w);
    const f = new Flow(w, false);
    const web = w.web;
    await f.call("POST", "/api/ib/sync/transactions?account_id=4");
    await w.setting("ib_token", "test-token");
    await w.setting("ib_transactions_query_id", "111");
    await w.setting("ib_nav_query_id", "222");
    web.add("GET", IB_SEND, { text: flexOk() });
    web.add("GET", IB_GET, { text: flexError("1019", "Statement generation in progress") });
    web.add("GET", IB_GET, { text: FLEX_STATEMENT });
    await f.call("POST", "/api/ib/sync/transactions?account_id=4");
    web.reset().add("GET", IB_SEND, { text: flexOk("REF42", "url", "https://gdcdyn.interactivebrokers.com/Universal/servlet/FlexStatementService.GetStatement") });
    web.add("GET", "https://gdcdyn.interactivebrokers.com/AccountManagement/FlexWebService/GetStatement", { text: FLEX_STATEMENT });
    await f.call("POST", "/api/ib/sync/nav?account_id=4");
    web.reset().add("GET", IB_SEND, { text: flexOk() }).add("GET", IB_GET, { text: FLEX_POSITIONS_ONLY });
    await f.call("POST", "/api/ib/sync/nav?account_id=5");
    await f.call("POST", "/api/ib/sync/nav?account_id=999");
    web.reset().add("GET", IB_SEND, { text: flexError("1012", "Token has expired.") });
    await f.call("POST", "/api/ib/sync/transactions?account_id=4");
    web.reset().add("GET", IB_SEND, { text: flexError("1020", "Invalid request") });
    await f.call("POST", "/api/ib/sync/transactions?account_id=4");
    web.reset().add("GET", IB_SEND, { text: flexError("1001", "Statement could not be generated") });
    await f.call("POST", "/api/ib/sync/transactions?account_id=4");
    web.reset().add("GET", IB_SEND, { status: 500 });
    await f.call("POST", "/api/ib/sync/transactions?account_id=4");
    web.reset().add("GET", IB_SEND, { status: 403 });
    await f.call("POST", "/api/ib/sync/transactions?account_id=4");
    web.reset().add("GET", IB_SEND, { error: "<urlopen error offline>" });
    await f.call("POST", "/api/ib/sync/nav?account_id=4");
    web.reset().add("GET", IB_SEND, { text: "<FlexStatementResponse><Status>Success</Status></FlexStatementResponse>" });
    await f.call("POST", "/api/ib/sync/nav?account_id=4");
    web.reset().add("GET", IB_SEND, { text: flexOk() }).add("GET", IB_GET, { text: flexError("1019") });
    await f.call("POST", "/api/ib/sync/nav?account_id=4");
    web.reset().add("GET", IB_SEND, { text: flexOk() }).add("GET", IB_GET, { text: flexError("1018", "Too many requests") });
    await f.call("POST", "/api/ib/sync/nav?account_id=4");
    expectSnapshot("integrations", "ib_flex", { steps: f.steps, calls: redactToken(web.calls), db: await dbState(w, since, 4),
      db_wallet: (await dbState(w, since, 5)).balances });
  });
});
