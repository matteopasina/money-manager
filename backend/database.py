"""Transitional facade over the Container's repositories (backend/db/).

Callers are moving to the repositories handed to them by the Container; until
they all have, these module-level helpers delegate to the container set at
startup by configure()."""
from __future__ import annotations

import sqlite3
from typing import TYPE_CHECKING, Optional

from backend.domain import Account, Budget, Category, KeywordRule
from backend.security.secrets import SECRET_MASK, SECRET_SETTINGS  # noqa: F401  (re-exported)

if TYPE_CHECKING:
    from backend.container import Container
    from backend.db.connection import Database

_container: Container | None = None


def configure(container: Container) -> None:
    """Point the module-level helpers at the app's Container (set at startup)."""
    global _container
    _container = container


def container() -> Container:
    if _container is None:
        raise RuntimeError("database not configured")
    return _container


def current() -> Database:
    return container().database


def get_connection() -> sqlite3.Connection:
    return current().connect()


def init_db() -> None:
    container().init_db()


# ── Settings, sync log, FX ─────────────────────────────────────────────────────

def get_setting(key: str, default: str = "") -> str:
    return container().app_settings.get(key, default)


def set_setting(key: str, value: str) -> None:
    container().app_settings.set(key, value)


def get_base_currency() -> str:
    return container().app_settings.base_currency()


def record_sync(integration: str, status: str, message: str = "") -> None:
    c = container()
    c.sync_log.record(integration, status, message, c.clock.now().isoformat())


def get_last_sync(integration: str, status: Optional[str] = None) -> dict | None:
    return container().sync_log.last(integration, status)


def get_fx_rates() -> list[dict]:
    return container().fx.list()


def upsert_fx_rate(currency: str, rate: float) -> None:
    c = container()
    c.fx.upsert(currency, rate, c.clock.now().isoformat())


def get_rate(currency: str) -> float:
    return container().fx.rate(currency)


# ── Accounts, balances, transactions ───────────────────────────────────────────

def get_accounts(active_only: bool = False) -> list[Account]:
    return container().accounts.list(active_only)


def add_account(name: str, currency: str, account_type: str) -> Account:
    return container().accounts.add(name, currency, account_type)


def update_account(account_id: int, name: str, currency: str, account_type: str, active: bool) -> None:
    container().accounts.update(account_id, name, currency, account_type, active)


def get_balances_df():
    import pandas as pd
    return pd.DataFrame(container().balances.rows(),
                        columns=["id", "date", "amount_native", "amount_base", "account_id", "account", "currency", "account_type"])


def upsert_balances(rows: list[tuple[int, str, float, float]]) -> int:
    return container().balances.upsert(rows)


def update_balance(balance_id: int, amount_native: float, amount_base: float) -> None:
    container().balances.update(balance_id, amount_native, amount_base)


def delete_balance(balance_id: int) -> None:
    container().balances.delete(balance_id)


_TX_COLUMNS = ["id", "date", "value_date", "description", "reference", "amount", "amount_base",
               "balance", "notes", "category", "account", "account_id"]


def get_transactions_df(account_id: Optional[int] = None, start: Optional[str] = None, end: Optional[str] = None):
    import pandas as pd
    return pd.DataFrame(container().transactions.rows(account_id, start, end), columns=_TX_COLUMNS)


def insert_transactions(rows: list[dict]) -> tuple[int, int]:
    return container().transactions.insert(rows)


def update_transaction_category(transaction_id: int, category: str | None) -> None:
    container().transactions.update_category(transaction_id, category)


# ── Categories, rules, budgets ─────────────────────────────────────────────────

def get_categories() -> list[Category]:
    return container().categories.list()


def upsert_category(cat: Category) -> Category:
    return container().categories.upsert(cat)


def delete_category(category_id: int) -> None:
    container().categories.delete(category_id)


def reset_default_category_colors() -> int:
    return container().categories.reset_default_colors()


def get_transfer_category_names() -> set[str]:
    return container().categories.transfer_names()


def get_keyword_rules() -> list[KeywordRule]:
    return container().categories.rules()


def upsert_keyword_rule(rule: KeywordRule) -> KeywordRule:
    return container().categories.upsert_rule(rule)


def delete_keyword_rule(rule_id: int) -> None:
    container().categories.delete_rule(rule_id)


def seed_keyword_rules_defaults() -> tuple[int, int]:
    return container().categories.seed_default_rules()


def get_budgets() -> list[Budget]:
    return container().budgets.list()


def upsert_budget(b: Budget) -> Budget:
    return container().budgets.upsert(b)


def delete_budget(budget_id: int) -> None:
    container().budgets.delete(budget_id)


# ── Spending aggregates ────────────────────────────────────────────────────────

def get_monthly_spend_by_category(start_month: Optional[str] = None, end_month: Optional[str] = None,
                                  categories: Optional[list[str]] = None) -> dict[str, dict[str, float]]:
    c = container()
    return c.transactions.monthly_spend_by_category(c.clock.today().isoformat(), c.categories.transfer_names(),
                                                    start_month, end_month, categories)


def get_monthly_total_spend(start_month: Optional[str] = None, end_month: Optional[str] = None) -> dict[str, float]:
    c = container()
    return c.transactions.monthly_total_spend(c.clock.today().isoformat(), c.categories.transfer_names(),
                                              start_month, end_month)


def get_transaction_cash_flow_averages(months: int = 6) -> dict:
    c = container()
    return c.transactions.cash_flow_averages(c.clock.today(), months)


def get_transaction_monthly_spend(months: int = 6) -> float:
    return get_transaction_cash_flow_averages(months)["spending"]


def get_transaction_avg_income() -> tuple[float, float]:
    averages = get_transaction_cash_flow_averages()
    return averages["income"], averages["income_median"]
