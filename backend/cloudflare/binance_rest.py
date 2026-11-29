"""BinanceClient for Workers: the seven Client methods the integration calls,
as signed REST requests over HttpClient (python-binance does not fit in a
Worker bundle). Endpoints and signing follow python-binance 1.0.29."""
from __future__ import annotations

import hashlib
import hmac
from typing import Any
from urllib.parse import urlencode

from backend.ports import Clock, HttpClient

API = "https://api.binance.com"


class BinanceApiError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(f"APIError(code={status}): {message}")
        self.status = status


class BinanceRestClient:
    def __init__(self, http: HttpClient, clock: Clock, key: str, secret: str):
        self.http, self.clock, self.key, self.secret = http, clock, key, secret

    def _call(self, method: str, path: str, params: dict | None = None, *, signed: bool = True) -> Any:
        query = dict(params or {})
        if signed:
            query["timestamp"] = int(self.clock.now().timestamp() * 1000)
            encoded = urlencode(query)
            query["signature"] = hmac.new(self.secret.encode(), encoded.encode(), hashlib.sha256).hexdigest()
        url = f"{API}{path}?{urlencode(query)}" if query else f"{API}{path}"
        headers = {"X-MBX-APIKEY": self.key} if signed else {}
        response = (self.http.post(url, headers=headers, timeout=15) if method == "POST"
                    else self.http.get(url, headers=headers, timeout=15))
        if not response.is_success:
            try:
                message = response.json().get("msg", "")
            except Exception:
                message = ""
            raise BinanceApiError(response.status_code, message or "request failed")
        return response.json()

    def get_deposit_history(self, **params):
        return self._call("GET", "/sapi/v1/capital/deposit/hisrec", params)

    def get_withdraw_history(self, **params):
        return self._call("GET", "/sapi/v1/capital/withdraw/history", params)

    def get_convert_trade_history(self, **params):
        return self._call("GET", "/sapi/v1/convert/tradeFlow", params)

    def get_simple_earn_flexible_rewards_history(self, **params):
        return self._call("GET", "/sapi/v1/simple-earn/flexible/history/rewardsRecord", params)

    def get_user_asset(self, **params):
        return self._call("POST", "/sapi/v3/asset/getUserAsset", params)

    def get_account(self, **params):
        return self._call("GET", "/api/v3/account", params)

    def get_all_tickers(self, **params):
        return self._call("GET", "/api/v3/ticker/price", params, signed=False)
