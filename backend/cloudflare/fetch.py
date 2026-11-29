"""HttpClient over the Workers `fetch` (httpx and urllib have no sockets there).

`fetch`, `resolve` and `to_js` are injected: inside a Worker they are js.fetch,
pyodide.ffi.run_sync and a dict→JS-object converter (see worker.py); tests pass
plain Python fakes."""
from __future__ import annotations

import json as jsonlib
import sys
from collections.abc import Callable
from typing import Any
from urllib.parse import urlencode

from backend.ports import HttpStatusError, TransportError

# What urllib sends locally. Workers' fetch sends no User-Agent, and some APIs
# refuse such requests (IB's Flex service answered 403).
DEFAULT_USER_AGENT = f"Python-urllib/{sys.version_info.major}.{sys.version_info.minor}"


class FetchResponse:
    """The slice of httpx.Response the integrations read."""

    def __init__(self, status_code: int, reason: str, body: bytes):
        self.status_code = status_code
        self.reason_phrase = reason
        self.content = body

    @property
    def is_success(self) -> bool:
        return 200 <= self.status_code < 300

    @property
    def text(self) -> str:
        return self.content.decode("utf-8", errors="replace")

    def json(self) -> Any:
        return jsonlib.loads(self.content)


class FetchHttpClient:
    def __init__(self, fetch: Callable[..., Any], resolve: Callable[[Any], Any],
                 to_js: Callable[[dict], Any] = lambda d: d, timeout_signal: Callable[[float], Any] | None = None):
        self._fetch = fetch
        self._resolve = resolve
        self._to_js = to_js
        self._timeout_signal = timeout_signal

    def _request(self, method: str, url: str, *, headers: dict | None, body: str | None, timeout: float) -> FetchResponse:
        headers = dict(headers or {})
        if not any(k.lower() == "user-agent" for k in headers):
            headers["User-Agent"] = DEFAULT_USER_AGENT
        init: dict[str, Any] = {"method": method, "headers": self._to_js(headers)}
        if body is not None:
            init["body"] = body
        if self._timeout_signal is not None:
            init["signal"] = self._timeout_signal(timeout)
        try:
            response = self._resolve(self._fetch(url, self._to_js(init)))
            data = bytes(self._resolve(response.arrayBuffer()).to_bytes()) if hasattr(response, "arrayBuffer") \
                else response.body
        except Exception as exc:   # DNS, refused, aborted by the timeout signal
            raise TransportError(str(exc)) from None
        return FetchResponse(int(response.status), str(getattr(response, "statusText", "")), data)

    def get(self, url, *, headers=None, params=None, timeout=15) -> FetchResponse:
        if params:
            url += ("&" if "?" in url else "?") + urlencode(params)
        return self._request("GET", url, headers=headers, body=None, timeout=timeout)

    def post(self, url, *, headers=None, json=None, timeout=15) -> FetchResponse:
        headers = dict(headers or {})
        body = None
        if json is not None:
            headers.setdefault("Content-Type", "application/json")
            body = jsonlib.dumps(json)
        return self._request("POST", url, headers=headers, body=body, timeout=timeout)

    def read(self, url, *, headers=None, timeout=30) -> bytes:
        response = self._request("GET", url, headers=headers, body=None, timeout=timeout)
        if not response.is_success:
            raise HttpStatusError(response.status_code, f"HTTP Error {response.status_code}: {response.reason_phrase}")
        return response.content
