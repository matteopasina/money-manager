"""Schema versions, tracked in PRAGMA user_version.

Migration 1 is the whole current schema (db/schema.py), written so it can also
be a D1 migration file. Later changes append (version, sql) pairs. Databases
from before versioning also get upgrade_legacy(), which repairs older column
layouts in place and is a no-op on an up-to-date database.
"""
from __future__ import annotations

import sqlite3

from backend.db.schema import SCHEMA
from backend.security.secrets import SECRET_SETTINGS, SecretStore

MIGRATIONS: list[tuple[int, str]] = [
    (1, SCHEMA),
]


def migrate(conn: sqlite3.Connection, secrets: SecretStore) -> None:
    version = conn.execute("PRAGMA user_version").fetchone()[0]
    for number, sql in MIGRATIONS:
        if number > version:
            conn.executescript(sql)
            conn.execute(f"PRAGMA user_version = {number}")
    upgrade_legacy(conn)
    encrypt_plaintext_secrets(conn, secrets)


def upgrade_legacy(conn: sqlite3.Connection) -> None:
    """Additive fixes for databases created by older versions (idempotent,
    run on every startup like before versioning existed)."""

    def cols(table: str) -> set:
        return {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}

    def table_sql(table: str) -> str:
        row = conn.execute(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
            (table,),
        ).fetchone()
        return row[0] if row else ""

    def rebuild_accounts_without_type_check() -> None:
        conn.execute("PRAGMA foreign_keys = OFF")
        conn.execute("""
            CREATE TABLE accounts_new (
                id           INTEGER PRIMARY KEY AUTOINCREMENT,
                name         TEXT    NOT NULL UNIQUE,
                currency     TEXT    NOT NULL DEFAULT 'EUR',
                account_type TEXT    NOT NULL DEFAULT 'other',
                active       INTEGER NOT NULL DEFAULT 1
            )
        """)
        account_cols = cols("accounts")
        account_type_expr = "account_type" if "account_type" in account_cols else "'other'"
        active_expr = "active" if "active" in account_cols else "1"
        conn.execute(f"""
            INSERT INTO accounts_new (id, name, currency, account_type, active)
            SELECT id, name, currency, {account_type_expr}, {active_expr}
            FROM accounts
        """)
        conn.execute("DROP TABLE accounts")
        conn.execute("ALTER TABLE accounts_new RENAME TO accounts")
        conn.execute("PRAGMA foreign_keys = ON")

    # categories: add color / is_income / is_transfer if missing
    cat_cols = cols("categories")
    if "color" not in cat_cols:
        conn.execute("ALTER TABLE categories ADD COLUMN color TEXT NOT NULL DEFAULT '#6b7280'")
    if "is_income" not in cat_cols:
        conn.execute("ALTER TABLE categories ADD COLUMN is_income INTEGER NOT NULL DEFAULT 0")
    if "is_transfer" not in cat_cols:
        conn.execute("ALTER TABLE categories ADD COLUMN is_transfer INTEGER NOT NULL DEFAULT 0")

    # accounts: rename 'type' → 'account_type' (old schema used 'type')
    account_cols = cols("accounts")
    if "type" in account_cols and "account_type" not in account_cols:
        conn.execute("ALTER TABLE accounts RENAME COLUMN type TO account_type")
        account_cols = cols("accounts")
    if "account_type" not in account_cols:
        conn.execute("ALTER TABLE accounts ADD COLUMN account_type TEXT NOT NULL DEFAULT 'other'")
    if "active" not in account_cols:
        conn.execute("ALTER TABLE accounts ADD COLUMN active INTEGER NOT NULL DEFAULT 1")
    if "CHECK" in table_sql("accounts").upper() and "ACCOUNT_TYPE" in table_sql("accounts").upper():
        rebuild_accounts_without_type_check()

    # transactions: rename 'movimento' → 'reference' (old BBVA import column name)
    tx_cols = cols("transactions")
    if "movimento" in tx_cols and "reference" not in tx_cols:
        conn.execute("ALTER TABLE transactions RENAME COLUMN movimento TO reference")
    # transactions: add amount_base if missing
    if "amount_base" not in cols("transactions"):
        conn.execute("ALTER TABLE transactions ADD COLUMN amount_base REAL")

    # fx_rates: rename 'rate_to_eur' → 'rate_to_base' (old schema was EUR-specific)
    if "rate_to_eur" in cols("fx_rates") and "rate_to_base" not in cols("fx_rates"):
        conn.execute("ALTER TABLE fx_rates RENAME COLUMN rate_to_eur TO rate_to_base")

    # balances: migrate old 'snapshots' table data (Streamlit-era schema)
    n_balances = conn.execute("SELECT COUNT(*) FROM balances").fetchone()[0]
    has_snapshots = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='snapshots'"
    ).fetchone()
    if n_balances == 0 and has_snapshots:
        conn.execute("""
            INSERT OR IGNORE INTO balances (account_id, date, amount_native, amount_base)
            SELECT account_id, date, amount_original, amount_eur
            FROM snapshots
        """)


def encrypt_plaintext_secrets(conn: sqlite3.Connection, secrets: SecretStore) -> None:
    """Encrypt any secret values still stored in plaintext."""
    for key in SECRET_SETTINGS:
        row = conn.execute("SELECT value FROM app_settings WHERE key = ?", (key,)).fetchone()
        if row and row[0] and not secrets.is_encrypted(row[0]):
            conn.execute("UPDATE app_settings SET value = ? WHERE key = ?", (secrets.encrypt(row[0]), key))
