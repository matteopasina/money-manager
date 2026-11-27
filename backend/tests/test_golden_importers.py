"""Every file adapter through /api/import: preview, confirm, and a re-import
that must insert nothing (idempotency). Files are tiny and invented."""
import io
import json
import sqlite3

import pytest

from test_golden_integrations import FLEX_STATEMENT, FLEX_POSITIONS_ONLY


def _xlsx(rows) -> bytes:
    from openpyxl import Workbook
    wb = Workbook()
    ws = wb.active
    for row in rows:
        ws.append(row)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


BBVA_ROWS = [
    ["Movimenti conto DEMO"],
    [],
    ["Data", "Data valuta", "Parola chiave", "Movimento", "Importo", "Disponibile", "Osservazioni"],
    ["03/11/2026", "02/11/2026", "SUPERMERCATO ESEMPIO", "Pagamento con carta", -42.1, 1957.9, None],
    ["05/11/2026", None, "STIPENDIO AZIENDA DEMO", "Bonifico", 2650, 4607.9, "Nota demo"],
    ["06/11/2026", "06/11/2026", "", "Commissione", -1, 4606.9, None],
    ["nonsense", None, "RIGA SBAGLIATA", None, -5, None, None],
    [None, None, None, None, None, None, None],
    ["07/11/2026", None, "AMAZON DEMO", None, "abc", None, None],
]

FILES = {
    "American Express (Italy)": ("amex.csv", (
        "Data,Descrizione,Importo\n"
        "11/03/2026,Hotel Esempio,\"123,45\"\n"
        "11/04/2026,Rimborso Esempio,\"-10,00\"\n"
        "11/05/2026,ADDEBITO IN C/C SALVO BUON FINE,\"-200,00\"\n").encode("utf-8-sig")),
    "BBVA (Spain)": ("bbva.xlsx", None),
    "Binance (Transactions)": ("binance.json", json.dumps({
        "deposits": [{"coin": "USDT", "amount": "10", "insertTime": 1793000000000, "txId": "d1"}],
        "withdrawals": [{"coin": "USDT", "amount": "4", "completeTime": 1793100000000}],
        "converts": [{"fromAsset": "USDT", "toAsset": "ETH", "fromAmount": "3", "createTime": "1793200000000"}],
        "rewards": [{"asset": "USDT", "amount": "0.5", "createTime": "2026-11-01"}],
    }).encode()),
    "Binance (Portfolio)": ("portfolio.json", json.dumps({"total_usdt": 321.5, "date": "2026-11-14"}).encode()),
    "Interactive Brokers (Transactions)": ("flex.xml", FLEX_STATEMENT.encode()),
    "Interactive Brokers (NAV)": ("nav.xml", FLEX_POSITIONS_ONLY.encode()),
    "Wide-format Snapshot CSV": ("snapshot.csv", (
        ",,,,,,\n"
        "Conto,,31/10/2026,30/11/2026,30/11/2026,15/12/2026,bad date\n"
        "Liquidi,,,,,,\n"
        "Conto Demo,\"1.234,56\",\"1.234,56\",\"1.300,00\",1300,€ 99,7\n"
        "Wallet Demo,100,92,n/a,-,,\n"
        "Totale,1,1,1,1,1,1\n"
        ",,,,,,\n").encode()),
}


def _content(name):
    filename, data = FILES[name]
    return filename, (_xlsx(BBVA_ROWS) if data is None else data)


def _new_rows(path, tx_since, bal_since):
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    out = {
        "transactions": [dict(r) for r in conn.execute(
            "SELECT account_id, date, value_date, description, reference, amount, amount_base, balance, notes, category "
            "FROM transactions WHERE id > ? ORDER BY id", (tx_since,))],
        "balances": [dict(r) for r in conn.execute(
            "SELECT account_id, date, amount_native, amount_base FROM balances WHERE id > ? ORDER BY id", (bal_since,))],
    }
    conn.close()
    return out


def _max_ids(path):
    conn = sqlite3.connect(path)
    try:
        return (conn.execute("SELECT MAX(id) FROM transactions").fetchone()[0],
                conn.execute("SELECT MAX(id) FROM balances").fetchone()[0])
    finally:
        conn.close()


@pytest.mark.parametrize("adapter", sorted(FILES))
def test_import_preview_confirm_and_reimport(api, demo_db, snapshot, adapter):
    account_id = {"Binance (Transactions)": 5, "Binance (Portfolio)": 5, "Interactive Brokers (Transactions)": 4,
                  "Interactive Brokers (NAV)": 4, "Wide-format Snapshot CSV": 2}.get(adapter, 3)
    tx_since, bal_since = _max_ids(demo_db)
    filename, data = _content(adapter)
    form = {"adapter_name": adapter, "account_id": str(account_id)}
    steps = {}
    written = None
    for step in ("preview", "confirm", "reimport"):
        url = "/api/import/preview" if step == "preview" else "/api/import/confirm"
        r = api.post(url, data=form, files={"file": (filename, io.BytesIO(data))})
        steps[step] = {"status": r.status_code, "body": r.json()}
        if step == "confirm":
            written = _new_rows(demo_db, tx_since, bal_since)
    steps["written"] = written
    assert _new_rows(demo_db, tx_since, bal_since) == written      # re-import changes nothing
    snapshot.check(adapter.lower().replace(" ", "_").replace("(", "").replace(")", ""), steps)


def test_import_errors(api, demo_db, snapshot):
    from fastapi.testclient import TestClient
    from main import app
    raw = TestClient(app, raise_server_exceptions=False)
    out = {}
    cases = {
        "unknown_adapter": ({"adapter_name": "Nope", "account_id": "1"}, ("x.csv", b"a")),
        "unknown_account": ({"adapter_name": "BBVA (Spain)", "account_id": "999"}, ("x.xlsx", b"a")),
        "missing_fields": ({"adapter_name": "BBVA (Spain)"}, ("x.xlsx", b"a")),
        "amex_non_eur_account": ({"adapter_name": "American Express (Italy)", "account_id": "5"},
                                 ("amex.csv", FILES["American Express (Italy)"][1])),
        "bbva_without_header": ({"adapter_name": "BBVA (Spain)", "account_id": "1"},
                                ("bbva.xlsx", _xlsx([["nothing"], ["here"]]))),
    }
    for name, (form, (filename, data)) in cases.items():
        r = raw.post("/api/import/preview", data=form, files={"file": (filename, io.BytesIO(data))})
        ctype = r.headers.get("content-type", "")
        out[name] = {"status": r.status_code, "body": r.json() if ctype.startswith("application/json") else r.text}
    snapshot.check("errors", out)


def test_adapter_detection(tmp_path, snapshot):
    """detect() of every adapter against every sample file."""
    import sys
    sys.path.insert(0, str(__import__("pathlib").Path(__file__).parent.parent))
    from adapters import REGISTRY
    paths = {}
    for name in FILES:
        filename, data = _content(name)
        p = tmp_path / filename
        p.write_bytes(data)
        paths[filename] = str(p)
    garbage = tmp_path / "garbage.bin"
    garbage.write_bytes(b"\x00\x01not a file")
    paths["garbage.bin"] = str(garbage)
    result = {name: {f: bool(cls().detect(p)) for f, p in sorted(paths.items())}
              for name, cls in sorted(REGISTRY.items())}
    snapshot.check("detection", result)
