"""What every integration offers the scheduler, and shared sync plumbing."""
from __future__ import annotations

from collections.abc import Callable
from typing import TYPE_CHECKING, Protocol

from backend.errors import IntegrationError

if TYPE_CHECKING:
    from backend.container import Container
    from backend.domain import Account


class Integration(Protocol):
    id: str      # sync_log key, e.g. "bbva"
    name: str    # shown in Connections

    def is_configured(self) -> bool: ...

    def sync(self) -> str:
        """Import what's new; returns the message stored in sync_log."""
        ...


def account_or_error(c: Container, account_id: int) -> Account:
    account = c.accounts.get(account_id)
    if account is None:
        raise IntegrationError(400, f"Account {account_id} not found")
    return account


def int_setting(c: Container, key: str) -> int | None:
    raw = c.app_settings.get(key, "").strip()
    return int(raw) if raw.isdigit() else None


def account_setting(c: Container, key: str) -> int:
    """The account a configured integration syncs into (is_configured() checked it)."""
    account_id = int_setting(c, key)
    if account_id is None:
        raise IntegrationError(400, f"Set {key} first")
    return account_id


def run_steps(steps: list[tuple[str, Callable[[], dict]]]) -> str:
    """Run every step even if one fails (a transactions failure must not
    prevent a fresh balance snapshot); fail with all messages if any did."""
    messages, failures = [], []
    for label, run in steps:
        try:
            messages.append(f"{label}: {run()['inserted']} imported.")
        except Exception as exc:
            failures.append(f"{label}: {exc}")
    if failures:
        raise IntegrationError(502, " ".join(messages + failures))
    return " ".join(messages)


def to_base(c: Container, amount: float, currency: str) -> float:
    base = c.app_settings.base_currency().upper()
    return amount if currency == base else amount * c.fx.rate(currency)
