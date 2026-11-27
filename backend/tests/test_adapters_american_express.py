import pytest

from backend.adapters.american_express import AmericanExpressAdapter


def statement(tmp_path, rows):
    path = tmp_path / "synthetic.csv"
    path.write_text('Data,Descrizione,Importo\n' + rows, encoding="utf-8-sig")
    return str(path)


def test_dates_signs_fees_refunds_and_categorisation(tmp_path):
    path = statement(tmp_path,
        '03/04/2025,Example hotel,"123,45"\n'
        '03/05/2025,Example refund,"-10,00"\n'
        '03/06/2025,ADDEBITO IN C/C SALVO BUON FINE,"-200,00"\n'
        '03/07/2025,IMPOSTA DI BOLLO,"2,00"\n'
        '03/07/2025,QUOTA ASSOCIATIVA MENSILE ESENTE DA IVA,"12,00"\n')
    adapter = AmericanExpressAdapter()
    rows = adapter.parse(path, 42, "EUR", "CZK", lambda _: 25,
                         categorise=lambda desc, ref: "Travel" if "hotel" in desc else "Other")
    assert adapter.detect(path)
    assert rows[0].date == "2025-03-04"  # month first, even for ambiguous dates
    assert rows[0].amount == -123.45
    assert rows[0].amount_base == -3086.25
    assert rows[0].category == "Travel"
    assert rows[1].amount == 10
    assert rows[2].amount == 200
    assert rows[2].category == "Transfer"
    assert [r.category for r in rows[3:]] == ["Bills", "Bills"]


@pytest.mark.parametrize("row", [
    '13/01/2025,Example,"10,00"', '03/01/2025,Example,"NaN"',
    '03/01/2025,Example,invalid', '03/01/2025,,"10,00"',
    '03/01/2025,Example,10.00',
    '03/01/2025,Example', '03/01/2025,ADDEBITO IN C/C SALVO BUON FINE,"10,00"',
])
def test_rejects_invalid_rows_without_partial_import_or_private_errors(tmp_path, row):
    path = statement(tmp_path, '03/01/2025,Private merchant,"5,00"\n' + row)
    with pytest.raises(ValueError, match="CSV line 3") as error:
        AmericanExpressAdapter().parse(path, 1, "EUR", "EUR", lambda _: 1)
    assert "Private merchant" not in str(error.value)


def test_api_import_roundtrip_is_idempotent(client, tmp_path):
    from backend import database as db
    account = db.add_account("Synthetic card", "EUR", "credit_card")
    path = statement(tmp_path, '03/04/2025,Example shop,"25,00"\n')
    from pathlib import Path
    payload = Path(path).read_bytes()
    data = {"adapter_name": AmericanExpressAdapter.NAME, "account_id": account.id}
    files = {"file": ("synthetic.csv", payload, "text/csv")}
    preview = client.post("/api/import/preview", data=data, files=files)
    assert preview.status_code == 200
    assert preview.json()["preview"][0]["amount"] == -25
    assert not db.container().transactions.rows(limit=1)
    assert client.post("/api/import/confirm", data=data, files=files).json() == {"inserted": 1, "skipped": 0}
    assert client.post("/api/import/confirm", data=data, files=files).json() == {"inserted": 0, "skipped": 1}


def test_requires_correct_header_and_eur_account(tmp_path):
    path = statement(tmp_path, '')
    with pytest.raises(ValueError, match="EUR"):
        AmericanExpressAdapter().parse(path, 1, "USD", "EUR", lambda _: 1)
    with open(path, "w") as source:
        source.write("Date,Description,Amount\n")
    assert not AmericanExpressAdapter().detect(path)
    with pytest.raises(ValueError, match="columns"):
        AmericanExpressAdapter().parse(path, 1, "EUR", "EUR", lambda _: 1)


def test_extended_csv_preserves_details_and_distinct_same_amount_purchases(tmp_path, client):
    import csv
    import json
    from backend import database as db
    from pathlib import Path
    account = db.add_account("Synthetic card", "EUR", "credit_card")
    path = tmp_path / "extended.csv"
    with path.open("w", encoding="utf-8-sig", newline="") as source:
        writer = csv.writer(source)
        writer.writerow(AmericanExpressAdapter._HEADER + AmericanExpressAdapter._EXTRA)
        for reference in ("SYNTHETIC-001", "SYNTHETIC-002"):
            writer.writerow(["03/04/2025", "Example shop", "25,00", "Synthetic details",
                             "Example shop", "Example street", "Example city", "00000",
                             "IT", reference, "Miscellaneous-Other"])
    adapter = AmericanExpressAdapter()
    assert adapter.detect(str(path))
    rows = adapter.parse(str(path), account.id, "EUR", "EUR", lambda _: 1)
    assert len({r.description for r in rows}) == 2
    assert rows[0].reference == "SYNTHETIC-001"
    assert json.loads(rows[0].notes)["Dettagli completi"] == "Synthetic details"
    data = {"adapter_name": adapter.NAME, "account_id": account.id}
    files = {"file": ("extended.csv", Path(path).read_bytes(), "text/csv")}
    assert client.post("/api/import/confirm", data=data, files=files).json() == {"inserted": 2, "skipped": 0}
    assert client.post("/api/import/confirm", data=data, files=files).json() == {"inserted": 0, "skipped": 2}
