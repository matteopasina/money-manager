from __future__ import annotations

from dataclasses import dataclass


@dataclass
class Account:
    name: str
    currency: str
    account_type: str        # free-form: "liquid", "stocks", "pension", anything
    active: bool = True
    id: int | None = None


@dataclass
class Balance:
    account_id: int
    date: str                # ISO YYYY-MM-DD
    amount_native: float     # in account's own currency
    amount_base: float       # in app base currency
    id: int | None = None


@dataclass
class Transaction:
    account_id: int
    date: str                # ISO YYYY-MM-DD
    description: str
    amount: float            # signed, in account currency (negative = expense)
    amount_base: float       # in app base currency
    category: str | None = None
    value_date: str | None = None
    reference: str | None = None   # bank-specific type code (formerly 'movimento')
    balance: float | None = None   # running account balance after this tx
    notes: str | None = None
    id: int | None = None


@dataclass
class Category:
    name: str
    color: str = "#6b7280"
    is_income: bool = False
    is_transfer: bool = False    # if True, excluded from spend calculations
    id: int | None = None


@dataclass
class KeywordRule:
    keyword: str             # lowercase; matched with 'in description/reference'
    category_name: str
    match_field: str = "any" # "description", "reference", or "any"
    priority: int = 0        # higher = evaluated first
    id: int | None = None


def persisted_id(entity) -> int:
    """The id of an entity loaded from the database (always set there)."""
    assert entity.id is not None
    return entity.id


# Reserved pseudo-category: a budget on ALL spending (uncategorised included).
TOTAL_BUDGET = "__total__"


@dataclass
class Budget:
    category_name: str       # links by name, like keyword_rules (no FK cascade)
    monthly_amount: float    # base currency
    rollover: bool = False   # unused budget carries into later months
    start_month: str = ""    # 'YYYY-MM', set server-side at creation; anchors rollover accrual
    active: bool = True
    id: int | None = None


def base_amount(row) -> float:
    """A transaction's amount in base currency, falling back to the native
    amount when amount_base wasn't computed (rows predating FX support)."""
    value = row["amount_base"]
    return float(row["amount"]) if value is None else float(value)
