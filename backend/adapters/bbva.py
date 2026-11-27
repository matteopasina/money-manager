"""
BBVA (Spain) — XLSX transaction export adapter.

BBVA exports are Excel files with an Italian-language header row containing
columns like "Data", "Parola chiave", "Importo", "Disponibile", etc.
This adapter detects the header row by scanning for those keywords, maps
the columns, and returns a list of Transaction domain objects.

Categorisation is NOT performed here — the caller should pass a categorise
function if auto-categorisation is desired.
"""
from __future__ import annotations

import logging
from collections.abc import Callable

from backend.adapters.base import BaseAdapter, Source, binary, parse_day_first
from backend.domain import Transaction

logger = logging.getLogger(__name__)


class BBVAAdapter(BaseAdapter):
    NAME = "BBVA (Spain)"
    FILE_TYPES = ["xlsx", "xls"]
    IMPORTS = "transactions"

    # Italian column keywords used to detect the header row
    _HEADER_KEYWORDS = {"data", "movimento", "importo", "disponibile", "parola chiave", "osservazioni"}

    def parse(
        self,
        source: Source,
        account_id: int,
        account_currency: str,
        base_currency: str,
        get_rate: Callable[[str], float],
        categorise: Callable[[str, str], str] | None = None,
    ) -> list[Transaction]:
        rows = _sheet_rows(source)
        header_row = next((i for i, row in enumerate(rows) if len(_cells(row) & self._HEADER_KEYWORDS) >= 2), None)
        if header_row is None:
            preview = "\n".join(str(r) for r in rows[:6])
            raise ValueError(f"Could not find BBVA header row. First rows:\n{preview}")

        # Map header cells to fields; the first matching rule wins per column.
        columns: dict[str, int] = {}
        for idx, cell in enumerate(rows[header_row]):
            c = str(cell).strip().lower() if cell is not None else ""
            field = ("value_date" if "data valuta" in c else "date" if c == "data" else
                     "description" if "parola chiave" in c else "reference" if "movimento" in c else
                     "amount" if "importo" in c else "balance" if "disponibile" in c else
                     "notes" if "osservazioni" in c else None)
            if field and field not in columns:
                columns[field] = idx
        missing = {"date", "description", "amount"} - set(columns)
        if missing:
            raise ValueError(f"Required columns not found: {missing}. Got: {list(rows[header_row])}")

        def get(row, field):
            idx = columns.get(field)
            return row[idx] if idx is not None and idx < len(row) else None

        rate = get_rate(account_currency)
        transactions = []
        for row in rows[header_row + 1:]:
            if get(row, "date") is None or get(row, "amount") is None:
                continue
            day = parse_day_first(get(row, "date"))
            if day is None:
                logger.warning("Could not parse date value %r — row will be skipped", get(row, "date"))
                continue
            amount = _number(get(row, "amount"))
            description = str(get(row, "description") if get(row, "description") is not None else "").strip()
            if amount is None or description == "":
                continue
            ref = str(get(row, "reference") or "").strip() or None
            value_date = get(row, "value_date")
            balance = _number(get(row, "balance"))
            transactions.append(Transaction(
                account_id=account_id,
                date=day,
                description=description,
                amount=amount,
                amount_base=round(amount * rate, 4),
                category=categorise(description, ref or "") if categorise else None,
                value_date=parse_day_first(value_date) if value_date is not None else None,
                reference=ref,
                balance=balance,
                notes=get(row, "notes") or None,
            ))
        return transactions

    def detect(self, source: Source) -> bool:
        try:
            return any(len(_cells(row) & self._HEADER_KEYWORDS) >= 3 for row in _sheet_rows(source, limit=10))
        except Exception as e:
            import warnings
            warnings.warn(f"BBVAAdapter.detect failed: {e}", stacklevel=2)
        return False


def _sheet_rows(source: Source, limit: int | None = None) -> list[tuple]:
    """Cell values of the first sheet, row by row (None for empty cells)."""
    from openpyxl import load_workbook
    wb = load_workbook(binary(source), read_only=True, data_only=True)
    try:
        return [tuple(r) for r in wb.worksheets[0].iter_rows(max_row=limit, values_only=True)]
    finally:
        wb.close()


def _cells(row) -> set[str]:
    return {str(v).strip().lower() for v in row if v is not None}


def _number(value) -> float | None:
    """A numeric cell or numeric text; None otherwise (pandas' to_numeric(coerce))."""
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return None if number != number else number
