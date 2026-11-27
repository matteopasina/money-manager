"""Adapters read uploaded bytes or a path alike, and take time from the Clock."""
import json
from datetime import UTC, date, datetime

from backend.adapters.binance import BinancePortfolioAdapter
from backend.adapters.snapshot_csv import SnapshotCSVAdapter


class FixedClock:
    def now(self):
        return datetime(2030, 1, 2, 3, 4, tzinfo=UTC)

    def local_now(self):
        return datetime(2030, 1, 2, 4, 4)

    def today(self):
        return date(2030, 1, 2)


def test_portfolio_without_date_uses_the_injected_clock():
    data = json.dumps({"total_usdt": 10}).encode()
    [balance] = BinancePortfolioAdapter(FixedClock()).parse(data, 1, "USDT", "EUR", lambda _: 0.5)
    assert (balance.date, balance.amount_base) == ("2030-01-02", 5.0)


def test_bytes_and_path_give_the_same_records(tmp_path):
    content = b",,\nConto,,31/10/2026\nConto Demo,,\"1.234,56\"\n"
    path = tmp_path / "snapshot.csv"
    path.write_bytes(content)
    adapter = SnapshotCSVAdapter()
    args = (1, "EUR", "EUR", lambda _: 1.0)
    assert adapter.parse(content, *args) == adapter.parse(str(path), *args) != []
