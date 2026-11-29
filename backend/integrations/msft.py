"""Quantity-based MSFT valuations (Yahoo Finance quote, Frankfurter FX).
Public requests never include holdings data."""
from __future__ import annotations

import json
import math
import threading
from datetime import UTC, datetime
from typing import TYPE_CHECKING
from urllib.parse import urlencode
from zoneinfo import ZoneInfo

from backend.domain import persisted_id

if TYPE_CHECKING:
    from backend.container import Container

KEY = "msft_positions"
QUOTE_URL = "https://query1.finance.yahoo.com/v8/finance/chart/MSFT?interval=1d&range=5d"
FX_URL = "https://api.frankfurter.dev/v1/latest?"
_LOCK = threading.RLock()


def _positive(value) -> float:
    number = float(value)
    if not math.isfinite(number) or number <= 0:
        raise ValueError("Invalid market price or exchange rate")
    return number


class MsftPositions:
    id, name = "msft", "Microsoft shares"

    def __init__(self, c: Container):
        self.c = c

    def positions(self) -> dict:
        return json.loads(self.c.app_settings.get(KEY, "{}"))

    def save_quantity(self, account_id: int, quantity: float) -> None:
        with _LOCK:
            data = self.positions()
            data[str(account_id)] = {"quantity": quantity, "valuation": None}
            self.c.app_settings.set(KEY, json.dumps(data))

    def _fetch(self, url: str):
        return json.loads(self.c.http.read(url, headers={"User-Agent": "Mozilla/5.0"}, timeout=15))

    def market_data(self, currencies) -> tuple[float, str, dict[str, float], str]:
        meta = self._fetch(QUOTE_URL)["chart"]["result"][0]["meta"]
        if meta["symbol"] != "MSFT" or meta["currency"] != "USD":
            raise ValueError("Unexpected instrument or quote currency")
        price = _positive(meta["regularMarketPrice"])
        quote_time = datetime.fromtimestamp(meta["regularMarketTime"], UTC)
        now = self.c.clock.now()
        if not -300 <= (now - quote_time).total_seconds() <= 7 * 86400:
            raise ValueError("MSFT quote is stale or has a future timestamp")
        rates, fx_date = {"USD": 1.0}, quote_time.date().isoformat()
        foreign = sorted(set(currencies) - {"USD"})
        if foreign:
            result = self._fetch(FX_URL + urlencode({"base": "USD", "symbols": ",".join(foreign)}))
            fx_date = result["date"]
            age = (now.date() - datetime.fromisoformat(fx_date).date()).days
            if result["base"] != "USD" or not 0 <= age <= 7:
                raise ValueError("Invalid or stale exchange rate")
            rates.update({currency: _positive(result["rates"][currency]) for currency in foreign})
        return price, quote_time.isoformat(), rates, fx_date

    def is_configured(self) -> bool:
        active = {a.id for a in self.c.accounts.all(active_only=True)}
        return any(int(i) in active for i in self.positions())

    def sync(self) -> str:
        with _LOCK:
            data = self.positions()
            accounts = {persisted_id(a): a for a in self.c.accounts.all(active_only=True) if str(a.id) in data}
            if not accounts:
                return "No active MSFT positions configured."
            base = self.c.app_settings.base_currency()
            price, quoted_at, rates, fx_date = self.market_data([base, *(a.currency for a in accounts.values())])
            now = self.c.clock.now()
            today = now.astimezone(ZoneInfo("Europe/Rome")).date().isoformat()
            snapshots = []
            # All public data is validated before any snapshot is written.
            for account_id, account in accounts.items():
                position = data[str(account_id)]
                usd = position["quantity"] * price
                native, value = round(usd * rates[account.currency], 2), round(usd * rates[base], 2)
                snapshots.append((account_id, today, native, value))
                position["valuation"] = dict(price_usd=price, quoted_at=quoted_at, fx_date=fx_date,
                                             usd_to_base=rates[base], base_currency=base, amount_base=value,
                                             updated_at=now.isoformat(), source="Yahoo Finance / Frankfurter")
            self.c.database.batch([self.c.balances.upsert_statement(snapshots),
                                   self.c.app_settings.set_statement(KEY, json.dumps(data))])
            return f"MSFT valuations updated for {len(accounts)} accounts."
