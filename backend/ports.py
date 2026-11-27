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


class HttpResponse(Protocol):
    status_code: int

    @property
    def is_success(self) -> bool: ...

    def json(self): ...


class HttpStatusError(Exception):
    """A non-2xx reply from read(); str() matches urllib's 'HTTP Error 500: ...'."""

    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


class TransportError(Exception):
    """The request never got a reply (DNS, refused, timeout)."""


class HttpClient(Protocol):
    """Outbound HTTP: httpx/urllib today, the Workers fetch later."""

    def get(self, url: str, *, headers: dict | None = None, params: dict | None = None,
            timeout: float = 15) -> HttpResponse: ...

    def post(self, url: str, *, headers: dict | None = None, json: dict | None = None,
             timeout: float = 15) -> HttpResponse: ...

    def read(self, url: str, *, headers: dict | None = None, timeout: float = 30) -> bytes:
        """Body of a GET; raises HttpStatusError or TransportError."""
        ...


class SyncScheduler(Protocol):
    """Runs the auto-sync periodically: a thread today, a Cron Trigger later."""

    def start(self) -> None: ...

    def stop(self) -> None: ...


class ResourceLoader(Protocol):
    """Static data files (backend/geodata/): files today, bundled assets or KV later."""

    def read_bytes(self, name: str) -> bytes | None:
        """The file's content, or None when it is not available."""
        ...
