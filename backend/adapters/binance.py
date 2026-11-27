import json
import logging
from datetime import datetime, timezone
from typing import Callable, Optional

from backend.adapters.base import BaseAdapter
from backend.domain import Balance, Transaction

logger = logging.getLogger(__name__)

STABLECOINS = {"USDT", "USDC", "BUSD", "DAI", "FDUSD", "TUSD", "USDP"}


def _ms_to_date(ts) -> str:
    """Convert a Binance timestamp (ms int, numeric string, or datetime string) to YYYY-MM-DD."""
    if isinstance(ts, str):
        for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%d"):
            try:
                return datetime.strptime(ts, fmt).strftime("%Y-%m-%d")
            except ValueError:
                continue
        ts = int(ts)  # numeric string like "1637112797000"
    return datetime.fromtimestamp(int(ts) / 1000, timezone.utc).strftime("%Y-%m-%d")


def _mapper(label: str, amount_of, asset_key: str, time_of, describe, ref_key: str, sign: int = 1):
    """A mapper from one Binance history list to Transactions. Rows that fail
    to parse are skipped with a warning; zero amounts are dropped."""
    def map_rows(rows: list, account_id: int, get_rate: Callable[[str], float],
                 categorise: Optional[Callable] = None) -> list[Transaction]:
        txns = []
        for row in rows:
            try:
                amount = float(amount_of(row))
                if amount == 0:
                    continue
                asset = row.get(asset_key, "")
                date = _ms_to_date(time_of(row))
                desc = describe(row, amount, asset)
                ref = row.get(ref_key, "")
                rate = get_rate(asset)
                txns.append(Transaction(
                    account_id=account_id, date=date, description=desc,
                    amount=sign * amount, amount_base=sign * amount * rate,
                    reference=ref, category=categorise(desc, ref) if categorise else None,
                ))
            except Exception as e:
                logger.warning("Binance: skipping %s row: %s", label, e)
        return txns
    return map_rows


map_deposits = _mapper("deposit", lambda r: r.get("amount", 0), "coin", lambda r: r["insertTime"],
                       lambda r, amount, coin: f"Deposit {coin}", "txId")
map_withdrawals = _mapper("withdrawal", lambda r: r.get("amount", 0), "coin",
                          lambda r: r.get("applyTime", r.get("completeTime", 0)),
                          lambda r, amount, coin: f"Withdrawal {coin}", "txId", sign=-1)
map_converts = _mapper("convert", lambda r: r.get("fromAmount", 0), "fromAsset", lambda r: r["createTime"],
                       lambda r, amount, asset: f"Convert {amount} {asset} → {r.get('toAsset', '')}", "orderId", sign=-1)
map_rewards = _mapper("reward", lambda r: r.get("rewards", r.get("amount", 0)), "asset",
                      lambda r: r.get("time", r.get("createTime", 0)),
                      lambda r, amount, asset: f"Earn reward {asset}", "projectId")


class BinanceTransactionsAdapter(BaseAdapter):
    NAME = "Binance (Transactions)"
    FILE_TYPES = ["json"]
    IMPORTS = "transactions"

    def parse(self, filepath, account_id, account_currency, base_currency, get_rate, categorise=None):
        with open(filepath) as f:
            data = json.load(f)
        return (
            map_deposits(data.get("deposits", []), account_id, get_rate, categorise) +
            map_withdrawals(data.get("withdrawals", []), account_id, get_rate, categorise) +
            map_converts(data.get("converts", []), account_id, get_rate, categorise) +
            map_rewards(data.get("rewards", []), account_id, get_rate, categorise)
        )

    def detect(self, filepath: str) -> bool:
        try:
            with open(filepath) as f:
                data = json.load(f)
            return any(k in data for k in ("deposits", "withdrawals", "converts", "rewards"))
        except Exception:
            return False


class BinancePortfolioAdapter(BaseAdapter):
    NAME = "Binance (Portfolio)"
    FILE_TYPES = ["json"]
    IMPORTS = "balances"

    def parse(self, filepath, account_id, account_currency, base_currency, get_rate):
        with open(filepath) as f:
            data = json.load(f)
        total_usdt = float(data.get("total_usdt", 0))
        date = data.get("date", datetime.now(timezone.utc).strftime("%Y-%m-%d"))
        rate = get_rate("USDT")
        return [Balance(
            account_id=account_id,
            date=date,
            amount_native=total_usdt,
            amount_base=total_usdt * rate,
        )]

    def detect(self, filepath: str) -> bool:
        try:
            with open(filepath) as f:
                data = json.load(f)
            return "total_usdt" in data and "date" in data
        except Exception:
            return False
