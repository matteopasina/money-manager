import io
import os
from abc import ABC, abstractmethod
from collections.abc import Callable
from pathlib import Path
from typing import Literal

from backend.domain import Balance, Transaction
from backend.ports import Clock

# What parse()/detect() read: the uploaded bytes (the API passes these, so no
# temporary file is needed), or a path (tests, scripts).
Source = str | os.PathLike | bytes


def read_bytes(source: Source) -> bytes:
    return bytes(source) if isinstance(source, (bytes, bytearray)) else Path(source).read_bytes()


def binary(source: Source) -> io.BytesIO:
    """A file-like object for parsers that take one (openpyxl, ElementTree)."""
    return io.BytesIO(read_bytes(source))


def text(source: Source, encoding: str = "utf-8-sig") -> io.StringIO:
    """Decoded text with line endings kept, like open(newline=""), for csv."""
    return io.StringIO(read_bytes(source).decode(encoding), newline="")


class BaseAdapter(ABC):
    NAME: str             # shown in UI dropdown, e.g. "BBVA (Spain)"
    FILE_TYPES: list[str] # accepted extensions without dot, e.g. ["xlsx"]
    IMPORTS: Literal["transactions", "balances"]

    def __init__(self, clock: Clock | None = None):
        if clock is None:
            from backend.infra import SystemClock
            clock = SystemClock()
        self.clock = clock

    @abstractmethod
    def parse(
        self,
        source: Source,
        account_id: int,
        account_currency: str,
        base_currency: str,
        get_rate: Callable[[str], float],
    ) -> list[Transaction | Balance]:
        """Parse the uploaded file and return domain objects."""
        ...

    def detect(self, source: Source) -> bool:
        """
        Optional: return True if this file looks like it belongs to this adapter.
        Used for auto-suggestion in the import UI.
        """
        return False


def parse_day_first(value) -> str | None:
    """'YYYY-MM-DD' from an Excel date cell or a day-first string ('03/11/2026'),
    None when it is not a date."""
    from datetime import date, datetime

    from dateutil import parser
    if isinstance(value, (datetime, date)):
        return value.strftime("%Y-%m-%d")
    try:
        return parser.parse(str(value).strip(), dayfirst=True).strftime("%Y-%m-%d")
    except (ValueError, OverflowError):
        return None
