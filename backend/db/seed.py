"""Rows every database starts with. Seeding is idempotent (INSERT OR IGNORE)."""
from __future__ import annotations

import sqlite3

from backend.fuel_prices_seed import FUEL_PRICES

# Colors match the frontend's warm "Meridian" palette (MoneyChart.tsx's
# ACCOUNT_PALETTE / globals.css --series-1..5) so category dots and the
# account/net-worth charts read as one system instead of clashing.
DEFAULT_CATEGORIES = [
    ("Groceries",     "#B8842B", False, False),
    ("Food",          "#3F7A55", False, False),
    ("Shopping",      "#6E5A3E", False, False),
    ("Transport",     "#A88B5C", False, False),
    ("Bills",         "#C97B4A", False, False),
    ("Housing",       "#8C9A6B", False, False),
    ("Health",        "#9A6B4A", False, False),
    ("Personal Care", "#9A7B6A", False, False),
    ("Cash Withdrawal", "#8A7864", False, False),
    ("Travel",        "#7A8C6B", False, False),
    ("Entertainment", "#B0915C", False, False),
    ("Sport",         "#5C7A6E", False, False),
    ("Investment",    "#D4A24C", False, True),   # is_transfer
    ("Income",        "#4A6741", True,  False),  # is_income
    ("Transfer",      "#8B6F47", False, True),   # is_transfer
    ("Trade",         "#D4A24C", False, True),
    ("Dividends",     "#4A6741", True, False),
    ("Other",         "#B0745C", False, False),
]

DEFAULT_SETTINGS = {
    "base_currency": "EUR",
    "llm_model": "gpt-6-luna",
    "auto_sync_enabled": "true",
    "auto_sync_interval_hours": "24",
    "usage_tracking_enabled": "true",
}

DEFAULT_RULES: list[tuple[str, str, str, int]] = [
    # Food
    ("ristorante",  "Food", "description", 0),
    ("osteria",     "Food", "description", 0),
    ("trattoria",   "Food", "description", 0),
    ("pizzeria",    "Food", "description", 0),
    ("braceria",    "Food", "description", 0),
    ("rifugio",     "Food", "description", 0),
    ("grill",       "Food", "description", 0),
    ("kfc",         "Food", "description", 0),
    ("mcdonald",    "Food", "description", 0),
    ("burger",      "Food", "description", 0),
    ("buonissimo",  "Food", "description", 0),
    # Groceries
    ("mercadona",   "Groceries", "description", 0),
    ("lidl",        "Groceries", "description", 0),
    ("esselunga",   "Groceries", "description", 0),
    ("carrefour",   "Groceries", "description", 0),
    ("conad",       "Groceries", "description", 0),
    ("eurospin",    "Groceries", "description", 0),
    ("aldi",        "Groceries", "description", 0),
    ("mercasosa",   "Groceries", "description", 0),
    # Transport
    ("repsol",      "Transport", "description", 0),
    ("agip",        "Transport", "description", 0),
    ("pago con tarjeta en gasolineras", "Transport", "description", 10),
    ("pago con tarjeta en transporte y alquiler de vehiculos", "Transport", "description", 10),
    ("pago con tarjeta en sector del automovil", "Transport", "description", 10),
    ("pago con tarjeta en autopistas y peajes", "Transport", "description", 10),
    # Sport
    ("decathlon",   "Sport", "description", 0),
    ("playtomic",   "Sport", "description", 0),
    ("palestra",    "Sport", "description", 0),
    ("piscina",     "Sport", "description", 0),
    ("rightfeeling","Sport", "description", 0),
    ("federcons",   "Sport", "description", 0),
    ("ski stop",    "Sport", "description", 0),
    # Travel
    ("hotel",       "Travel", "description", 0),
    ("booking",     "Travel", "description", 0),
    ("airbnb",      "Travel", "description", 0),
    ("trenitalia",  "Travel", "description", 0),
    ("ryanair",     "Travel", "description", 0),
    ("easyjet",     "Travel", "description", 0),
    ("funivia",     "Sport", "description", 0),
    ("funivie",     "Sport", "description", 0),
    # Entertainment
    ("netflix",     "Entertainment", "description", 0),
    ("spotify",     "Entertainment", "description", 0),
    ("prime video", "Entertainment", "description", 0),
    ("disney",      "Entertainment", "description", 0),
    ("starplex",    "Entertainment", "description", 0),
    ("cinema",      "Entertainment", "description", 0),
    # Health
    ("farmacia",    "Health", "description", 0),
    ("clinicsport", "Health", "description", 0),
    # Personal care
    # Bills
    ("enel",        "Bills", "description", 0),
    ("vodafone",    "Bills", "description", 0),
    ("fastweb",     "Bills", "description", 0),
    ("addebito american express", "Bills", "description", 0),
    ("wind tre",    "Bills", "description", 0),
    ("iliad",       "Bills", "description", 0),
    ("pago con tarjeta de tasa, seguros, impuestos", "Bills", "description", 10),
    ("impuesto de timbre", "Bills", "description", 10),
    # Shopping
    ("amazon",      "Shopping", "description", 0),
    ("zara",        "Shopping", "description", 0),
    ("pago con tarjeta en discos, libros, fotos y pc's", "Shopping", "description", 10),
    # Cash withdrawals
    ("ret. efectivo", "Cash Withdrawal", "description", 10),
    ("cash at ",      "Cash Withdrawal", "description", 10),
    ("rit. contanti a debito con carta", "Cash Withdrawal", "description", 10),
    # Transfers between own accounts (not real income/spend)
    ("deposits/withdrawals", "Transfer", "reference", 0),
    ("google pay top-up", "Transfer", "description", 10),
    # BBVA via Enable Banking uses Spanish descriptions (Excel exports were Italian)
    ("abono de nomina", "Income", "description", 0),
    ("a fronte del saldo mensile", "Income", "description", 10),
    ("pago con tarjeta en supermercados", "Groceries", "description", 10),
    ("ordenes pago emitidas", "Investment", "description", 0),
    # IB dividend credits and their withholding-tax rows (negative) net together
    ("cash dividend", "Dividends", "description", 0),
]


def seed_version() -> str:
    """Changes whenever the defaults below change."""
    import hashlib
    import json
    data = json.dumps([FUEL_PRICES, DEFAULT_CATEGORIES, sorted(DEFAULT_SETTINGS.items())], default=str)
    return hashlib.sha256(data.encode()).hexdigest()[:16]


SEED_MARKER = "_seed_version"


def seed_is_current(conn: sqlite3.Connection) -> bool:
    row = conn.execute("SELECT value FROM app_settings WHERE key = ?", (SEED_MARKER,)).fetchone()
    return row is not None and row[0] == seed_version()


def mark_seeded(conn: sqlite3.Connection) -> None:
    conn.execute("INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)", (SEED_MARKER, seed_version()))


def seed(conn: sqlite3.Connection) -> None:
    conn.executemany("INSERT OR IGNORE INTO fuel_prices (month, eur_per_litre) VALUES (?, ?)", FUEL_PRICES)
    conn.executemany(
        "INSERT OR IGNORE INTO categories (name, color, is_income, is_transfer) VALUES (?, ?, ?, ?)",
        [(name, color, int(is_income), int(is_transfer)) for name, color, is_income, is_transfer in DEFAULT_CATEGORIES],
    )
    conn.executemany("INSERT OR IGNORE INTO app_settings (key, value) VALUES (?, ?)", DEFAULT_SETTINGS.items())
