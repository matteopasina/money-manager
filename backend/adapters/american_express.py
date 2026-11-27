"""Italian Amex CSV: US-style dates, decimal commas, positive card charges."""
from __future__ import annotations

import csv
import json
import re
from collections import Counter
from collections.abc import Callable
from datetime import datetime
from decimal import Decimal, InvalidOperation
from pathlib import Path

from backend.adapters.base import BaseAdapter
from backend.domain import Transaction


class AmericanExpressAdapter(BaseAdapter):
    NAME = "American Express (Italy)"
    FILE_TYPES = ["csv"]
    IMPORTS = "transactions"
    _HEADER = ["Data", "Descrizione", "Importo"]
    _EXTRA = ["Dettagli completi", "Compare sul tuo estratto conto come", "Indirizzo",
              "Città/Stato", "CAP", "Paese", "Riferimento", "Categoria"]

    def parse(
        self, filepath: str, account_id: int, account_currency: str,
        base_currency: str, get_rate: Callable[[str], float],
        categorise: Callable[[str, str], str] | None = None,
    ) -> list[Transaction]:
        if account_currency != "EUR":
            raise ValueError("American Express Italy CSV requires an EUR account")
        rate = get_rate(account_currency)
        records = []
        with Path(filepath).open(encoding="utf-8-sig", newline="") as source:
            reader = csv.reader(source)
            header = next(reader, None)
            if header not in (self._HEADER, self._HEADER + self._EXTRA):
                raise ValueError("Expected Amex CSV columns: Data,Descrizione,Importo")
            for line, row in enumerate(reader, start=2):
                if not row or all(not value.strip() for value in row):
                    continue
                try:
                    if len(row) != len(header):
                        raise ValueError
                    date = datetime.strptime(row[0].strip(), "%m/%d/%Y").date().isoformat()
                    description = row[1].strip()
                    raw_amount = row[2].strip()
                    if not re.fullmatch(r"[+-]?(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{2})?", raw_amount):
                        raise ValueError
                    amount = -Decimal(raw_amount.replace(".", "").replace(",", "."))
                    if not description or not amount.is_finite():
                        raise ValueError
                except (ValueError, InvalidOperation):
                    # Do not echo private statement contents in errors or logs.
                    raise ValueError(f"Invalid Amex transaction at CSV line {line}") from None
                normalised = " ".join(description.upper().split())
                extras = dict(zip(header[3:], row[3:], strict=False))
                reference = extras.get("Riferimento", "").strip() or None
                if normalised == "ADDEBITO IN C/C SALVO BUON FINE":
                    if amount <= 0:
                        raise ValueError(f"Unexpected Amex payment sign at CSV line {line}")
                    category = "Transfer"
                elif normalised in {"IMPOSTA DI BOLLO", "QUOTA ASSOCIATIVA MENSILE ESENTE DA IVA"}:
                    category = "Bills"
                else:
                    category = categorise(description, reference or "") if categorise else None  # type: ignore[assignment]
                records.append(Transaction(
                    account_id=account_id, date=date, description=description,
                    amount=float(amount), amount_base=round(float(amount) * rate, 4),
                    category=category, reference=reference,
                    notes=json.dumps(extras, ensure_ascii=False) if extras else None,
                ))
        # The existing database deduplicates by date/description/amount. Distinct
        # Amex references can identify genuine purchases with the same values.
        counts = Counter((r.date, r.description, r.amount) for r in records)
        for record in records:
            if counts[(record.date, record.description, record.amount)] > 1:
                if not record.reference:
                    raise ValueError("Repeated Amex transactions require the CSV with extra details")
                record.description += f" [Amex: {record.reference}]"
        return records

    def detect(self, filepath: str) -> bool:
        try:
            with Path(filepath).open(encoding="utf-8-sig", newline="") as source:
                return next(csv.reader(source), None) in (self._HEADER, self._HEADER + self._EXTRA)
        except (OSError, UnicodeError, csv.Error):
            return False
