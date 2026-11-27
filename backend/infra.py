"""Local (single-process) implementations of the ports in backend/ports.py."""
from __future__ import annotations

from datetime import date, datetime, timezone


class SystemClock:
    def now(self) -> datetime:
        return datetime.now(timezone.utc)

    def local_now(self) -> datetime:
        return datetime.now()

    def today(self) -> date:
        return date.today()
