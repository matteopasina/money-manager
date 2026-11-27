from abc import ABC, abstractmethod
from collections.abc import Callable
from typing import Literal

from backend.domain import Balance, Transaction


class BaseAdapter(ABC):
    NAME: str             # shown in UI dropdown, e.g. "BBVA (Spain)"
    FILE_TYPES: list[str] # accepted extensions without dot, e.g. ["xlsx"]
    IMPORTS: Literal["transactions", "balances"]

    @abstractmethod
    def parse(
        self,
        filepath: str,
        account_id: int,
        account_currency: str,
        base_currency: str,
        get_rate: Callable[[str], float],
    ) -> list[Transaction | Balance]:
        """Parse the uploaded file and return domain objects."""
        ...

    def detect(self, filepath: str) -> bool:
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
