"""Integrations without the network: Enable Banking (BBVA, Revolut), Binance,
IB Flex and the auto-sync scheduler. Every payload is invented; credentials
are throwaway test values (a key pair generated per run, fake tokens).
Each snapshot pins the HTTP responses, the outbound calls and what was
written to transactions, balances and sync_log."""
import sqlite3

import pytest

EB = "https://api.enablebanking.com"
IB_SEND = "https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/SendRequest"
IB_GET = "https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/GetStatement"


@pytest.fixture(scope="session")
def test_private_key() -> str:
    """Throwaway RSA key generated for this test run only (never stored)."""
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    return key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                             serialization.NoEncryption()).decode()


class Flow:
    def __init__(self, api):
        self.api = api
        self.steps = []

    def __call__(self, method, url, **kwargs):
        r = self.api.request(method, url, **kwargs)
        self.steps.append({"request": f"{method} {url}", "status": r.status_code, "body": r.json()})
        return r

    def setting(self, key, value):
        assert self.api.put(f"/api/settings/{key}", json={"value": value}).status_code == 200


@pytest.fixture
def flow(api, demo_db):
    global DEMO_MAX_TX_ID
    DEMO_MAX_TX_ID = max_tx_id(demo_db)
    return Flow(api)


DEMO_MAX_TX_ID = 10**9   # replaced per test by the demo DB's last id


def max_tx_id(path) -> int:
    conn = sqlite3.connect(path)
    try:
        return conn.execute("SELECT MAX(id) FROM transactions").fetchone()[0]
    finally:
        conn.close()


def db_state(path, account_id=None):
    """Rows the flow wrote: transactions after the demo data, recent balances, sync_log."""
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    where, params = ("AND account_id = ?", (account_id,)) if account_id else ("", ())
    bwhere, bparams = ("WHERE account_id = ?", (account_id,)) if account_id else ("", ())
    out = {
        "transactions": [dict(r) for r in conn.execute(
            f"SELECT account_id, date, value_date, description, reference, amount, amount_base, balance, notes, category "
            f"FROM transactions WHERE id > ? {where} ORDER BY id", (DEMO_MAX_TX_ID, *params))],
        "balances": [dict(r) for r in conn.execute(
            f"SELECT account_id, date, amount_native, amount_base FROM balances {bwhere} ORDER BY date DESC, id DESC LIMIT 5",
            bparams)],
        "sync_log": [dict(r) for r in conn.execute("SELECT integration, status, message, ran_at FROM sync_log ORDER BY id")],
    }
    conn.close()
    return out


def _eb_tx(amount, indicator, booking, currency="EUR", info=("NEGOZIO DEMO",), ref="REF-1", value_date=None):
    return {"transaction_amount": {"amount": str(amount), "currency": currency}, "credit_debit_indicator": indicator,
            "booking_date": booking, "value_date": value_date, "remittance_information": list(info),
            "entry_reference": ref}


@pytest.mark.parametrize("bank", ["bbva", "revolut"])
def test_enable_banking_flow(flow, fake_web, demo_db, snapshot, test_private_key, bank):
    flow("POST", f"/api/{bank}/connect")                                  # no credentials
    flow("POST", f"/api/{bank}/sync/transactions?account_id=1")           # no credentials
    flow.setting("enablebanking_application_id", "test-app-id")
    flow.setting("enablebanking_private_key", "not a pem key")
    fake_web.add("GET", f"{EB}/aspsps", json={})
    flow("GET", f"/api/{bank}/aspsps")                                    # unsignable key → 400
    flow.setting("enablebanking_private_key", test_private_key)
    fake_web.reset().add("GET", f"{EB}/aspsps", json={"aspsps": [
        {"name": "BBVA", "country": "IT"}, {"name": "Revolut", "country": "LT"}, {"name": "Banca Demo", "country": "IT"}]})
    flow("GET", f"/api/{bank}/aspsps")
    flow("GET", f"/api/{bank}/aspsps?country=it&search=demo")
    flow("POST", f"/api/{bank}/connect")                                  # institution not saved → 400
    flow.setting(f"{bank}_eb_aspsp_name", "Banca Demo")
    flow.setting(f"{bank}_eb_aspsp_country", "IT")
    fake_web.add("POST", f"{EB}/auth", json={"url": "https://auth.example.test/start"})
    flow("POST", f"/api/{bank}/connect")
    flow("POST", f"/api/{bank}/connect?redirect_uri=https://localhost:5174/connections")
    fake_web.add("POST", f"{EB}/sessions", json={"session_id": "sess-demo", "accounts": [
        {"uid": "uid-demo-1", "name": "Conto Demo", "currency": "EUR"}, {"uid": "uid-demo-2"}]})
    flow("POST", f"/api/{bank}/exchange-code?code=code-demo")
    fake_web.add("GET", f"{EB}/sessions/sess-demo", json={
        "status": "AUTHORIZED", "access": {"valid_until": "2027-05-01T00:00:00Z"}, "accounts": ["a", "b"]})
    flow("GET", f"/api/{bank}/link-status")
    fake_web.reset().add("GET", f"{EB}/sessions/sess-demo", json={"status": "EXPIRED"})
    flow("GET", f"/api/{bank}/link-status")
    fake_web.reset().add("GET", f"{EB}/sessions/sess-demo", json={"status": "PENDING"})
    flow("GET", f"/api/{bank}/link-status")
    fake_web.reset().add("GET", f"{EB}/sessions/sess-demo", status=401,
                         json={"error": "EXPIRED_SESSION", "message": "Session expired"})
    flow("GET", f"/api/{bank}/link-status")
    fake_web.reset().add("GET", f"{EB}/sessions/sess-demo", status=503, text="not json")
    flow("GET", f"/api/{bank}/link-status")
    flow.setting(f"{bank}_eb_tx_date_from", "2026-10-01")
    fake_web.reset()
    fake_web.add("GET", f"{EB}/accounts/uid-demo-1/transactions", json={"transactions": [
        _eb_tx("12.50", "DBIT", "2026-11-10", info=("SUPERMERCATO DEMO", "MILANO"), ref="E1", value_date="2026-11-09"),
        _eb_tx("2650", "CRDT", "2026-10-27", info=("STIPENDIO AZIENDA DEMO",), ref="E2"),
        _eb_tx("0", "DBIT", "2026-10-20"),
    ], "continuation_key": "page-2"})
    fake_web.add("GET", f"{EB}/accounts/uid-demo-1/transactions", json={"transactions": [
        _eb_tx("20", "DBIT", "2026-10-15", currency="USD", info=(), ref=None),
        {"transaction_amount": {"amount": "not-a-number"}},
        {"transaction_amount": {"amount": "5", "currency": "EUR"}, "credit_debit_indicator": "DBIT",
         "transaction_date": "2026-10-12T10:00:00", "transaction_id": "TID-9", "remittance_information": None},
    ]})
    flow("POST", f"/api/{bank}/sync/transactions?account_id=1")
    flow("POST", f"/api/{bank}/sync/transactions?account_id=1&days=91")
    flow("POST", f"/api/{bank}/sync/transactions?account_id=999")
    fake_web.add("GET", f"{EB}/accounts/uid-demo-1/balances", json={"balances": [
        {"balance_type": "ITAV", "balance_amount": {"amount": "1.00", "currency": "EUR"}},
        {"balance_type": "CLBD", "balance_amount": {"amount": "4321.09", "currency": "EUR"}}]})
    flow("POST", f"/api/{bank}/sync/balances?account_id=1")
    fake_web.add("GET", f"{EB}/accounts/uid-demo-1/balances", json={"balances": [
        {"balance_type": "XPCD", "balance_amount": {"amount": "100", "currency": "USD"}}]})
    flow("POST", f"/api/{bank}/sync/balances?account_id=5")
    fake_web.add("GET", f"{EB}/accounts/uid-demo-1/balances", json={"balances": []})
    flow("POST", f"/api/{bank}/sync/balances?account_id=1")
    fake_web.reset().add("GET", f"{EB}/accounts/uid-demo-1/transactions", json={"transactions": [], "continuation_key": "k"})
    flow("POST", f"/api/{bank}/sync/transactions?account_id=1")            # repeated page → 502
    import httpx
    fake_web.reset().add("GET", f"{EB}/accounts", error=httpx.ConnectError("offline"))
    flow("POST", f"/api/{bank}/sync/balances?account_id=1")                # unreachable → 503
    fake_web.reset().add("POST", f"{EB}/sessions", error=httpx.ConnectError("offline"))
    flow("POST", f"/api/{bank}/exchange-code?code=again")
    fake_web.reset().add("POST", f"{EB}/sessions", status=400, json={"message": "Code already used"})
    flow("POST", f"/api/{bank}/exchange-code?code=again")
    flow.setting(f"{bank}_eb_tx_date_from", "2027-01-01")
    fake_web.reset().add("GET", f"{EB}/accounts/uid-demo-1/transactions", json={"transactions": []})
    flow("POST", f"/api/{bank}/sync/transactions?account_id=1")            # BBVA: floor in the future
    flow.setting(f"{bank}_eb_account_uid", "")
    flow("POST", f"/api/{bank}/sync/transactions?account_id=1")            # not linked
    flow("POST", f"/api/{bank}/sync/balances?account_id=1")
    snapshot.check(f"enable_banking_{bank}", {"steps": flow.steps, "calls": fake_web.calls, "db": db_state(demo_db)})


class FakeBinanceClient:
    """Stands in for binance.client.Client; records calls, returns invented data."""
    calls: list = []
    fail: set = set()

    def __init__(self, key, secret):
        FakeBinanceClient.calls.append(("init", key == "test-key", secret == "test-secret"))

    def _record(self, name, kwargs, value):
        FakeBinanceClient.calls.append((name, sorted(kwargs)))
        if name in FakeBinanceClient.fail:
            raise RuntimeError(f"{name} unavailable")
        return value

    def get_deposit_history(self, **kw):
        return self._record("get_deposit_history", kw, [
            {"coin": "USDT", "amount": "100", "insertTime": 1793000000000, "txId": "dep-1"},
            {"coin": "BTC", "amount": "0", "insertTime": 1793000000000},
            {"coin": "ETH", "amount": "0.5", "insertTime": "2026-10-01 10:00:00", "txId": "dep-2"},
            {"coin": "ETH", "amount": "1"}])

    def get_withdraw_history(self, **kw):
        return self._record("get_withdraw_history", kw, [
            {"coin": "USDT", "amount": "40", "applyTime": "2026-10-20 08:00:00", "txId": "wd-1"}])

    def get_convert_trade_history(self, **kw):
        return self._record("get_convert_trade_history", kw, {"list": [
            {"fromAsset": "USDT", "toAsset": "BTC", "fromAmount": "25", "createTime": 1793500000000, "orderId": 77}]})

    def get_simple_earn_flexible_rewards_history(self, **kw):
        return self._record("get_simple_earn_flexible_rewards_history", kw, {"rows": [
            {"asset": "USDT", "rewards": "0.12", "time": 1793600000000, "projectId": "p1"}]})

    def get_user_asset(self, **kw):
        return self._record("get_user_asset", kw, [
            {"asset": "USDT", "free": "50", "locked": "0"}, {"asset": "BTC", "free": "0.01", "locked": "0.001"},
            {"asset": "DEMO", "free": "3", "locked": "0"}, {"asset": "NOPE", "free": "1", "locked": "0"},
            {"asset": "ZERO", "free": "0", "locked": "0"}])

    def get_account(self, **kw):
        return self._record("get_account", kw, {"balances": [
            {"asset": "USDC", "free": "10", "locked": "0"}, {"asset": "BTC", "free": "0", "locked": "0"}]})

    def get_all_tickers(self, **kw):
        return self._record("get_all_tickers", kw, [
            {"symbol": "BTCUSDT", "price": "60000"}, {"symbol": "DEMOBTC", "price": "0.0001"}])


@pytest.fixture
def fake_binance(monkeypatch):
    import binance.client
    FakeBinanceClient.calls = []
    FakeBinanceClient.fail = set()
    monkeypatch.setattr(binance.client, "Client", FakeBinanceClient)
    return FakeBinanceClient


def test_binance_flow(flow, fake_binance, demo_db, snapshot):
    flow("POST", "/api/binance/sync/transactions?account_id=5")              # no credentials
    flow.setting("binance_api_key", "test-key")
    flow.setting("binance_api_secret", "test-secret")
    flow("POST", "/api/binance/sync/transactions?account_id=999")
    flow("POST", "/api/binance/sync/transactions?account_id=5")
    flow("POST", "/api/binance/sync/transactions?account_id=5")              # idempotent
    flow("POST", "/api/binance/sync/portfolio?account_id=5")
    fake_binance.fail = {"get_user_asset", "get_convert_trade_history"}
    flow("POST", "/api/binance/sync/portfolio?account_id=5")                 # fallback to get_account
    flow("POST", "/api/binance/sync/transactions?account_id=5")
    snapshot.check("binance", {"steps": flow.steps, "calls": fake_binance.calls, "db": db_state(demo_db, 5)})


def _flex_ok(ref="REF42", url_tag="Url", base=IB_GET):
    return f"<FlexStatementResponse><Status>Success</Status><ReferenceCode>{ref}</ReferenceCode><{url_tag}>{base}</{url_tag}></FlexStatementResponse>"


def _flex_error(code, message="Demo error"):
    return f"<FlexStatementResponse><Status>Fail</Status><ErrorCode>{code}</ErrorCode><ErrorMessage>{message}</ErrorMessage></FlexStatementResponse>"


FLEX_STATEMENT = """<FlexQueryResponse queryName="demo"><FlexStatements><FlexStatement>
<CashTransactions>
 <CashTransaction currency="USD" amount="12.34" description="DEMO CASH DIVIDEND" type="Dividends" dateTime="20261101;093000"/>
 <CashTransaction currency="EUR" amount="-1.5" description="DEMO FEE" type="Other Fees" dateTime="20261102"/>
 <CashTransaction currency="EUR" amount="0" description="ZERO" type="Other" dateTime="20261102"/>
 <CashTransaction currency="EUR" amount="5" description="BAD DATE" type="Other" dateTime="nope"/>
 <CashTransaction currency="EUR" amount="1000" description="DEMO DEPOSIT" type="Deposits/Withdrawals" dateTime="20261103"/>
</CashTransactions>
<Trades>
 <Trade currency="USD" symbol="DEMO" quantity="3" tradePrice="10.5" buySell="BUY" netCash="-31.5" tradeDate="20261104"/>
 <Trade currency="EUR" symbol="ZERO" netCash="0" tradeDate="20261104"/>
</Trades>
<EquitySummaryInBase>
 <EquitySummaryByReportDateInBase reportDate="20261112" total="15500.25"/>
 <EquitySummaryByReportDateInBase reportDate="20261113" total="15600.75"/>
 <EquitySummaryByReportDateInBase reportDate="20261113" total="1"/>
 <EquitySummaryByReportDateInBase reportDate="" total="5"/>
</EquitySummaryInBase>
<ChangeInNAV reportDate="20261114" endingNAV="15700"/>
</FlexStatement></FlexStatements></FlexQueryResponse>"""

FLEX_POSITIONS_ONLY = """<FlexQueryResponse><FlexStatements><FlexStatement><OpenPositions>
 <OpenPosition reportDate="20261114" positionValue="100.5"/>
 <OpenPosition reportDate="20261114" positionValue="200"/>
 <OpenPosition reportDate="bad" positionValue="1"/>
</OpenPositions></FlexStatement></FlexStatements></FlexQueryResponse>"""


def test_ib_flex_flow(flow, fake_web, demo_db, snapshot):
    import urllib.error
    flow("POST", "/api/ib/sync/transactions?account_id=4")                   # not configured
    flow.setting("ib_token", "test-token")
    flow.setting("ib_transactions_query_id", "111")
    flow.setting("ib_nav_query_id", "222")
    fake_web.add("GET", IB_SEND, text=_flex_ok())
    fake_web.add("GET", IB_GET, text=_flex_error("1019", "Statement generation in progress"))
    fake_web.add("GET", IB_GET, text=FLEX_STATEMENT)
    flow("POST", "/api/ib/sync/transactions?account_id=4")
    fake_web.reset().add("GET", IB_SEND, text=_flex_ok(url_tag="url",
                                                        base="https://gdcdyn.interactivebrokers.com/Universal/servlet/FlexStatementService.GetStatement"))
    fake_web.add("GET", "https://gdcdyn.interactivebrokers.com/AccountManagement/FlexWebService/GetStatement", text=FLEX_STATEMENT)
    flow("POST", "/api/ib/sync/nav?account_id=4")
    fake_web.reset().add("GET", IB_SEND, text=_flex_ok()).add("GET", IB_GET, text=FLEX_POSITIONS_ONLY)
    flow("POST", "/api/ib/sync/nav?account_id=5")
    flow("POST", "/api/ib/sync/nav?account_id=999")
    fake_web.reset().add("GET", IB_SEND, text=_flex_error("1012", "Token has expired."))
    flow("POST", "/api/ib/sync/transactions?account_id=4")
    fake_web.reset().add("GET", IB_SEND, text=_flex_error("1020", "Invalid request"))
    flow("POST", "/api/ib/sync/transactions?account_id=4")
    fake_web.reset().add("GET", IB_SEND, text=_flex_error("1001", "Statement could not be generated"))
    flow("POST", "/api/ib/sync/transactions?account_id=4")                   # 503, retried 3×
    fake_web.reset().add("GET", IB_SEND, status=500)
    flow("POST", "/api/ib/sync/transactions?account_id=4")                   # transport retries → 502
    fake_web.reset().add("GET", IB_SEND, status=403)
    flow("POST", "/api/ib/sync/transactions?account_id=4")
    fake_web.reset().add("GET", IB_SEND, error=urllib.error.URLError("offline"))
    flow("POST", "/api/ib/sync/nav?account_id=4")
    fake_web.reset().add("GET", IB_SEND, text="<FlexStatementResponse><Status>Success</Status></FlexStatementResponse>")
    flow("POST", "/api/ib/sync/nav?account_id=4")
    fake_web.reset().add("GET", IB_SEND, text=_flex_ok()).add("GET", IB_GET, text=_flex_error("1019"))
    flow("POST", "/api/ib/sync/nav?account_id=4")                            # never ready → 504
    fake_web.reset().add("GET", IB_SEND, text=_flex_ok()).add("GET", IB_GET, text=_flex_error("1018", "Too many requests"))
    flow("POST", "/api/ib/sync/nav?account_id=4")
    calls = [{**c, "url": c["url"].replace("t=test-token", "t=<token>")} for c in fake_web.calls]
    snapshot.check("ib_flex", {"steps": flow.steps, "calls": calls, "db": db_state(demo_db, 4),
                               "db_wallet": db_state(demo_db, 5)["balances"]})
