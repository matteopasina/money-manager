"""Binance: deposits, withdrawals, converts and Earn rewards of the last 90
days, plus a portfolio snapshot valued in USDT."""
from __future__ import annotations

import logging
from typing import TYPE_CHECKING

from backend.adapters.binance import STABLECOINS, map_converts, map_deposits, map_rewards, map_withdrawals
from backend.categoriser import categorise
from backend.errors import IntegrationError
from backend.integrations.base import account_or_error, account_setting, int_setting

if TYPE_CHECKING:
    from backend.container import Container

logger = logging.getLogger(__name__)


class BinanceIntegration:
    id, name = "binance", "Binance"

    def __init__(self, c: Container):
        self.c = c

    def _client(self):
        try:
            from binance.client import Client
        except ImportError:   # pragma: no cover - it is a requirement
            raise IntegrationError(500, "python-binance is not installed. Add it to requirements.txt and rebuild the Docker image.") from None
        key = self.c.app_settings.get("binance_api_key", "").strip()
        secret = self.c.app_settings.get("binance_api_secret", "").strip()
        if not key or not secret:
            raise IntegrationError(400, "Set Binance API key and secret in Settings first")
        return Client(key, secret)

    @staticmethod
    def _safe(client, method: str, **kwargs):
        """client.method(**kwargs), or None if the method is missing or fails."""
        fn = getattr(client, method, None)
        if fn is None:
            logger.warning("Binance: method %s not found on client", method)
            return None
        try:
            return fn(**kwargs)
        except Exception as e:
            logger.warning("Binance API %s failed: %s", method, e)
            return None

    def sync_transactions(self, account_id: int) -> dict:
        client = self._client()
        account_or_error(self.c, account_id)   # 400 for an unknown account, before any API call
        ts = self.c.clock.now().timestamp()
        since, now = int((ts - 90 * 86400) * 1000), int(ts * 1000)
        deposits = self._safe(client, "get_deposit_history", startTime=since) or []
        withdrawals = self._safe(client, "get_withdraw_history", startTime=since) or []
        converts = (self._safe(client, "get_convert_trade_history", startTime=since, endTime=now) or {}).get("list", [])
        rewards = (self._safe(client, "get_simple_earn_flexible_rewards_history", startTime=since) or {}).get("rows", [])
        rules = self.c.categories.rules()
        rate = self.c.fx.rate

        def cat(desc, ref):
            return categorise(desc, ref, rules)
        txns = (map_deposits(deposits, account_id, rate, cat) + map_withdrawals(withdrawals, account_id, rate, cat)
                + map_converts(converts, account_id, rate, cat) + map_rewards(rewards, account_id, rate, cat))
        inserted, skipped = self.c.transactions.insert([vars(t) for t in txns])
        return {"inserted": inserted, "skipped": skipped}

    def sync_portfolio(self, account_id: int) -> dict:
        client = self._client()
        account_or_error(self.c, account_id)   # 400 for an unknown account, before any API call
        # Non-zero balances: sapi/v3/asset/getUserAsset first, the account endpoint as fallback.
        assets = self._safe(client, "get_user_asset", needBtcValuation=False)
        if assets is None:
            assets = [b for b in client.get_account().get("balances", [])
                      if float(b.get("free", 0)) + float(b.get("locked", 0)) > 0]
        tickers = {t["symbol"]: float(t["price"]) for t in client.get_all_tickers()}
        btc_usdt = tickers.get("BTCUSDT", 0.0)
        total_usdt = 0.0
        for asset in assets:
            coin = asset.get("asset", "")
            qty = float(asset.get("free", 0)) + float(asset.get("locked", 0))
            if qty == 0:
                continue
            if coin in STABLECOINS:
                total_usdt += qty
            elif f"{coin}USDT" in tickers:
                total_usdt += qty * tickers[f"{coin}USDT"]
            elif f"{coin}BTC" in tickers and btc_usdt:
                total_usdt += qty * tickers[f"{coin}BTC"] * btc_usdt
            else:
                logger.warning("Binance: cannot price %s, skipping", coin)
        today = self.c.clock.now().strftime("%Y-%m-%d")
        inserted = self.c.balances.upsert([(account_id, today, total_usdt, total_usdt * self.c.fx.rate("USDT"))])
        return {"inserted": inserted, "skipped": 0}

    def is_configured(self) -> bool:
        return bool(self.c.app_settings.get("binance_api_key", "").strip()
                    and self.c.app_settings.get("binance_api_secret", "").strip()
                    and int_setting(self.c, "binance_account_id"))

    def sync(self) -> str:
        account_id = account_setting(self.c, "binance_account_id")
        t = self.sync_transactions(account_id)
        p = self.sync_portfolio(account_id)
        return f"Transactions: {t['inserted']} new. Portfolio: {p['inserted']} snapshot."
