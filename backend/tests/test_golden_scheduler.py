"""Auto-sync scheduler: due logic, interval parsing, disabled auto-sync and
per-integration error isolation, through run_all_syncs() and /api/sync.
Every integration is configured with invented credentials and answered by
fakes; nothing reaches the network."""
import sqlite3
from datetime import timedelta

from test_golden_integrations import (  # noqa: F401  (fixtures)
    EB,
    FLEX_STATEMENT,
    IB_GET,
    IB_SEND,
    FakeBinanceClient,
    _eb_tx,
    _flex_ok,
    fake_binance,
    test_private_key,
)

YAHOO = "https://query1.finance.yahoo.com/v8/finance/chart/MSFT"
FX = "https://api.frankfurter.dev/v1/latest"


def configure_everything(api, key):
    settings = {
        "auto_sync_enabled": "true", "auto_sync_interval_hours": "24",
        "ib_token": "test-token", "ib_transactions_query_id": "111", "ib_nav_query_id": "222", "ib_account_id": "4",
        "binance_api_key": "test-key", "binance_api_secret": "test-secret", "binance_account_id": "5",
        "enablebanking_application_id": "test-app-id", "enablebanking_private_key": key,
        "revolut_eb_account_uid": "uid-rev", "revolut_account_id": "3",
        "bbva_eb_account_uid": "uid-bbva", "bbva_account_id": "1",
    }
    for k, v in settings.items():
        assert api.put(f"/api/settings/{k}", json={"value": v}).status_code == 200
    assert api.put("/api/stock-positions/4", json={"quantity": 2}).status_code == 200


def answer_everything(web, *, bbva_transactions_fail=False, binance_fail=False):
    web.reset()
    web.add("GET", IB_SEND, text=_flex_ok()).add("GET", IB_GET, text=FLEX_STATEMENT)
    web.add("GET", f"{EB}/accounts/uid-rev/transactions", json={"transactions": [_eb_tx("9.99", "DBIT", "2026-11-12", ref="R1")]})
    web.add("GET", f"{EB}/accounts/uid-rev/balances", json={"balances": [
        {"balance_type": "CLBD", "balance_amount": {"amount": "-120.5", "currency": "EUR"}}]})
    if bbva_transactions_fail:
        web.add("GET", f"{EB}/accounts/uid-bbva/transactions", status=401, json={"error": "EXPIRED_SESSION", "message": "Expired"})
    else:
        web.add("GET", f"{EB}/accounts/uid-bbva/transactions", json={"transactions": []})
    web.add("GET", f"{EB}/accounts/uid-bbva/balances", json={"balances": [
        {"balance_type": "CLBD", "balance_amount": {"amount": "5000", "currency": "EUR"}}]})
    web.add("GET", YAHOO, json={"chart": {"result": [{"meta": {
        "symbol": "MSFT", "currency": "USD", "regularMarketPrice": 410.0, "regularMarketTime": 1794690000}}]}})
    web.add("GET", FX, json={"base": "USD", "date": "2026-11-14", "rates": {"EUR": 0.86}})
    FakeBinanceClient.fail = {"get_all_tickers"} if binance_fail else set()


def sync_log(path):
    conn = sqlite3.connect(path)
    rows = conn.execute("SELECT integration, status, message, ran_at FROM sync_log ORDER BY id").fetchall()
    conn.close()
    return [list(r) for r in rows]


def test_run_now_isolates_failures_and_logs_each_integration(api, demo_db, fake_web, fake_binance,
                                                            test_private_key, snapshot):
    configure_everything(api, test_private_key)
    answer_everything(fake_web, bbva_transactions_fail=True, binance_fail=True)
    run = api.post("/api/sync/run-now").json()
    calls = [{**c, "url": c["url"].replace("t=test-token", "t=<token>")} for c in fake_web.calls]
    snapshot.check("run_now_mixed", {"run": run, "sync_log": sync_log(demo_db), "calls": calls})


def test_due_logic_interval_and_disabled(api, demo_db, fake_web, fake_binance, test_private_key, frozen, snapshot):
    import dbhelpers as db
    sync = db.container().sync
    configure_everything(api, test_private_key)
    steps = {}
    answer_everything(fake_web)
    steps["first_run_all_due"] = sync.run_all()
    steps["immediately_after_up_to_date"] = sync.run_all()
    frozen.tick(timedelta(hours=23, minutes=59))
    steps["status_before_interval"] = api.get("/api/sync/status").json()
    frozen.tick(timedelta(minutes=1))
    steps["status_at_interval"] = api.get("/api/sync/status").json()
    api.put("/api/sync/settings", json={"enabled": False, "interval_hours": 24})
    steps["disabled_skips_due"] = sync.run_all()
    steps["disabled_but_forced"] = sync.run_all(force=True)
    api.put("/api/settings/auto_sync_enabled", json={"value": "true"})
    for raw in ["abc", "0.25", "2"]:
        api.put("/api/settings/auto_sync_interval_hours", json={"value": raw})
        frozen.tick(timedelta(hours=1, minutes=30))
        steps[f"interval_{raw}"] = [r["result"] for r in sync.run_all()]
    api.put("/api/settings/ib_account_id", json={"value": "x4"})
    api.put("/api/settings/revolut_eb_account_uid", json={"value": "  "})
    api.patch("/api/accounts/4", json={"active": False})
    steps["partly_unconfigured"] = sync.run_all(force=True)
    steps["sync_log"] = sync_log(demo_db)
    snapshot.check("due_logic", steps)


def test_scheduler_thread_lifecycle():
    """start() runs one daemon thread (idempotent); the loop runs a tick after
    the startup delay, survives a failing tick, and stops on stop()."""
    import threading

    from backend.infra import ThreadSyncScheduler
    ran = threading.Event()
    ticks = []

    def fake_run():
        ticks.append(1)
        if len(ticks) == 1:
            raise RuntimeError("first tick fails")
        ran.set()
    scheduler = ThreadSyncScheduler(fake_run, startup_delay=0, tick_seconds=0.01)
    scheduler.start()
    first = scheduler._thread
    scheduler.start()
    assert scheduler._thread is first and first.daemon and first.name == "auto-sync"
    assert ran.wait(5)
    scheduler.stop()
    first.join(5)
    assert not first.is_alive()
    assert len(ticks) >= 2


def test_scheduler_stops_during_startup_delay():
    from backend.infra import ThreadSyncScheduler
    called = []
    scheduler = ThreadSyncScheduler(lambda: called.append(1), startup_delay=30)
    scheduler.start()
    scheduler.stop()
    scheduler._thread.join(5)
    assert not scheduler._thread.is_alive() and called == []


def test_run_now_one_integration_at_a_time_matches_all_at_once(api, demo_db, fake_web, fake_binance,
                                                              test_private_key):
    """The app's Sync now calls run-now once per integration; together the calls
    give the same results and sync log as the all-at-once run snapshot."""
    import json

    from conftest import SNAPSHOT_DIR
    expected = json.loads((SNAPSHOT_DIR / "scheduler" / "run_now_mixed.json").read_text())
    configure_everything(api, test_private_key)
    answer_everything(fake_web, bbva_transactions_fail=True, binance_fail=True)
    results, last = [], None
    for integration in ["ib", "binance", "revolut", "bbva", "msft"]:
        last = api.post(f"/api/sync/run-now?integration={integration}").json()
        results += last["results"]
    assert json.loads(json.dumps(results)) == expected["run"]["results"]
    assert {k: v for k, v in last.items() if k != "results"} == {k: v for k, v in expected["run"].items() if k != "results"}
    assert sync_log(demo_db) == expected["sync_log"]
    assert api.post("/api/sync/run-now?integration=nope").status_code == 404


def test_cron_limit_syncs_one_due_integration_per_run(api, demo_db, fake_web, fake_binance, test_private_key):
    import dbhelpers as db
    sync = db.container().sync
    configure_everything(api, test_private_key)
    answer_everything(fake_web)
    order = []
    for _ in range(6):
        ran = [r["id"] for r in sync.run_all(limit=1) if r["result"] in ("success", "error")]
        order.append(ran)
    assert order == [["ib"], ["binance"], ["revolut"], ["bbva"], ["msft"], []]
