"""Small interfaces to the platform, so the Cloudflare move swaps adapters
(backend/infra.py today) instead of touching domain code."""
from __future__ import annotations

from collections.abc import Callable
from datetime import date, datetime
from typing import Any, Protocol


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


class LlmClient(Protocol):
    """OpenAI-style chat completions: LiteLLM locally, plain HTTP on Workers."""

    def ensure_available(self) -> None:
        """Raise ImportError when no LLM backend can be used."""
        ...

    def complete(self, **kwargs: Any) -> Any:
        """litellm.completion(**kwargs)-shaped call; returns an object with
        .choices[0].message.content / .tool_calls and .finish_reason."""
        ...


class BinanceClient(Protocol):
    """The python-binance Client methods the Binance integration calls."""

    def get_deposit_history(self, **params: Any) -> Any: ...
    def get_withdraw_history(self, **params: Any) -> Any: ...
    def get_convert_trade_history(self, **params: Any) -> Any: ...
    def get_simple_earn_flexible_rewards_history(self, **params: Any) -> Any: ...
    def get_user_asset(self, **params: Any) -> Any: ...
    def get_account(self, **params: Any) -> Any: ...
    def get_all_tickers(self, **params: Any) -> Any: ...


BinanceClientFactory = Callable[[str, str], BinanceClient]

# (payload, PEM private key, key id) → compact RS256 JWT: PyJWT locally,
# WebCrypto on Workers (RSA in WebAssembly costs ~1 s of CPU per signature).
Rs256Signer = Callable[[dict, str, str], str]


class ResourceLoader(Protocol):
    """Static data files (backend/geodata/): files today, bundled assets or KV later."""

    def read_bytes(self, name: str) -> bytes | None:
        """The file's content, or None when it is not available."""
        ...
