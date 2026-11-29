"""Local (single-process) implementations of the ports in backend/ports.py."""
from __future__ import annotations

import logging
import threading
import urllib.error
import urllib.request
from collections.abc import Callable
from datetime import UTC, date, datetime

from backend.ports import HttpStatusError, TransportError

logger = logging.getLogger(__name__)


class SystemClock:
    def now(self) -> datetime:
        return datetime.now(UTC)

    def local_now(self) -> datetime:
        return datetime.now()

    def today(self) -> date:
        return date.today()


class LocalHttpClient:
    """httpx for JSON APIs; urllib for plain reads (IB Flex, market data)."""

    def get(self, url, *, headers=None, params=None, timeout=15):
        import httpx  # imported on use: the Worker bundle does not ship httpx
        try:
            return httpx.get(url, headers=headers, params=params, timeout=timeout)
        except httpx.RequestError as exc:
            raise TransportError(str(exc)) from None

    def post(self, url, *, headers=None, json=None, timeout=15):
        import httpx
        try:
            return httpx.post(url, headers=headers, json=json, timeout=timeout)
        except httpx.RequestError as exc:
            raise TransportError(str(exc)) from None

    def read(self, url, *, headers=None, timeout=30) -> bytes:
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=headers or {}), timeout=timeout) as response:
                return response.read()
        except urllib.error.HTTPError as exc:
            raise HttpStatusError(exc.code, str(exc)) from None
        except (urllib.error.URLError, TimeoutError) as exc:
            raise TransportError(str(exc)) from None


class ThreadSyncScheduler:
    """A daemon thread: one run shortly after startup ("sync on app start"),
    then one every `tick_seconds`. A failing run never stops the loop."""

    def __init__(self, run: Callable[[], object], *, startup_delay: float = 10, tick_seconds: float = 30 * 60):
        self.run = run
        self.startup_delay = startup_delay
        self.tick_seconds = tick_seconds
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        if self._thread is not None and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._loop, name="auto-sync", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()

    def _loop(self) -> None:
        if self._stop.wait(self.startup_delay):
            return
        while True:
            try:
                self.run()
            except Exception:
                logger.exception("Auto-sync tick failed")
            if self._stop.wait(self.tick_seconds):
                return


class LiteLlmClient:
    """Any provider through LiteLLM (looked up at call time, so tests can patch it)."""

    def ensure_available(self) -> None:
        import litellm
        litellm.suppress_debug_info = True

    def complete(self, **kwargs):
        import litellm
        litellm.suppress_debug_info = True
        return litellm.completion(**kwargs)


def pyjwt_rs256(payload: dict, private_key: str, kid: str) -> str:
    import jwt
    return jwt.encode(payload, private_key, algorithm="RS256", headers={"kid": kid})


def python_binance_client(key: str, secret: str):
    from binance.client import Client
    return Client(key, secret)


class FileResourceLoader:
    def __init__(self, base_dir):
        self.base_dir = base_dir

    def read_bytes(self, name: str) -> bytes | None:
        path = self.base_dir / name
        return path.read_bytes() if path.exists() else None
