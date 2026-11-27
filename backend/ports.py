"""Small interfaces to the platform, so the Cloudflare move swaps adapters
(backend/infra.py today) instead of touching domain code."""
from __future__ import annotations

from datetime import date, datetime
from typing import Protocol


class Clock(Protocol):
    def now(self) -> datetime:
        """Aware UTC timestamp."""
        ...

    def local_now(self) -> datetime:
        """Naive local wall-clock time."""
        ...

    def today(self) -> date:
        """Local calendar date."""
        ...
