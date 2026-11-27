import sqlite3
import os
from datetime import date, datetime, timezone
from typing import Optional

from cryptography.fernet import Fernet, InvalidToken

from backend.domain import Account, Balance, Budget, Transaction, Category, KeywordRule

from backend.db.connection import Database

_database: Database | None = None


def configure(database: Database) -> None:
    """Point the module-level helpers at the app's Database (set at startup)."""
    global _database, _fernet
    _database, _fernet = database, None


def current() -> Database:
    if _database is None:
        raise RuntimeError("database not configured")
    return _database

# ── Secret settings encryption ─────────────────────────────────────────────────
# These settings hold credentials. They are encrypted at rest (Fernet) with a
# key kept in a separate 0600 file next to the DB, so a copied finances.db alone
# is useless. They are also masked by the settings API — never sent to the
# browser (see routers/settings.py).

SECRET_SETTINGS = {
    "enablebanking_private_key",
    "binance_api_secret",
    "ib_token",
    "llm_api_key",
}

SECRET_MASK = "__secret__"  # placeholder the API returns instead of the value

_ENC_PREFIX = "enc:"
_fernet: Optional[Fernet] = None


def _get_fernet() -> Fernet:
    """Load (or create on first use) the encryption key stored beside the DB."""
    global _fernet
    if _fernet is None:
        key_path = current().path + ".key"
        if os.path.exists(key_path):
            with open(key_path, "rb") as f:
                key = f.read().strip()
        else:
            key = Fernet.generate_key()
            fd = os.open(key_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "wb") as f:
                f.write(key)
        _fernet = Fernet(key)
    return _fernet


def _encrypt_secret(value: str) -> str:
    return _ENC_PREFIX + _get_fernet().encrypt(value.encode()).decode()


def _decrypt_secret(stored: str) -> str:
    if not stored.startswith(_ENC_PREFIX):
        return stored  # legacy plaintext (migrated on startup)
    try:
        return _get_fernet().decrypt(stored[len(_ENC_PREFIX):].encode()).decode()
    except (InvalidToken, ValueError):
        # Key file lost/replaced — treat as unset rather than crash
        return ""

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


# ── Connection ─────────────────────────────────────────────────────────────────

def get_connection() -> sqlite3.Connection:
    return current().connect()


# ── Init ───────────────────────────────────────────────────────────────────────

def init_db() -> None:
    with get_connection() as conn:
        conn.executescript("""
            CREATE TABLE IF NOT EXISTS accounts (
                id           INTEGER PRIMARY KEY AUTOINCREMENT,
                name         TEXT    NOT NULL UNIQUE,
                currency     TEXT    NOT NULL DEFAULT 'EUR',
                account_type TEXT    NOT NULL DEFAULT 'other',
                active       INTEGER NOT NULL DEFAULT 1
            );

            CREATE TABLE IF NOT EXISTS balances (
                id             INTEGER PRIMARY KEY AUTOINCREMENT,
                account_id     INTEGER NOT NULL REFERENCES accounts(id),
                date           TEXT    NOT NULL,
                amount_native  REAL    NOT NULL,
                amount_base    REAL    NOT NULL,
                UNIQUE(account_id, date)
            );

            CREATE TABLE IF NOT EXISTS fx_rates (
                currency    TEXT PRIMARY KEY,
                rate_to_base REAL NOT NULL,
                updated_at  TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS transactions (
                id           INTEGER PRIMARY KEY AUTOINCREMENT,
                account_id   INTEGER NOT NULL REFERENCES accounts(id),
                date         TEXT    NOT NULL,
                value_date   TEXT,
                description  TEXT    NOT NULL,
                reference    TEXT,
                amount       REAL    NOT NULL,
                amount_base  REAL,
                balance      REAL,
                notes        TEXT,
                category     TEXT,
                UNIQUE(account_id, date, description, amount)
            );

            CREATE TABLE IF NOT EXISTS categories (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                name        TEXT    NOT NULL UNIQUE,
                color       TEXT    NOT NULL DEFAULT '#6b7280',
                is_income   INTEGER NOT NULL DEFAULT 0,
                is_transfer INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS keyword_rules (
                id            INTEGER PRIMARY KEY AUTOINCREMENT,
                keyword       TEXT    NOT NULL,
                category_name TEXT    NOT NULL,
                match_field   TEXT    NOT NULL DEFAULT 'any',
                priority      INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS app_settings (
                key   TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sync_log (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                integration TEXT NOT NULL,
                status      TEXT NOT NULL,   -- 'success' | 'error'
                message     TEXT,
                ran_at      TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS budgets (
                id             INTEGER PRIMARY KEY AUTOINCREMENT,
                category_name  TEXT    NOT NULL UNIQUE,
                monthly_amount REAL    NOT NULL,
                rollover       INTEGER NOT NULL DEFAULT 0,
                start_month    TEXT    NOT NULL,
                active         INTEGER NOT NULL DEFAULT 1
            );

            -- Movements (Google Timeline import). Location history is as
            -- sensitive as the financial data: it lives only in this DB.
            CREATE TABLE IF NOT EXISTS movement_segments (
                id            INTEGER PRIMARY KEY AUTOINCREMENT,
                start_time    TEXT NOT NULL,     -- ISO with UTC offset
                end_time      TEXT NOT NULL,
                start_date    TEXT NOT NULL,     -- local YYYY-MM-DD
                duration_s    INTEGER NOT NULL DEFAULT 0,
                type          TEXT NOT NULL,     -- IN_PASSENGER_VEHICLE, WALKING, FLYING...
                distance_m    REAL NOT NULL DEFAULT 0,
                start_lat     REAL NOT NULL,
                start_lon     REAL NOT NULL,
                end_lat       REAL NOT NULL,
                end_lon       REAL NOT NULL,
                start_country TEXT NOT NULL DEFAULT '',
                start_region  TEXT NOT NULL DEFAULT '',
                start_city    TEXT NOT NULL DEFAULT '',
                end_country   TEXT NOT NULL DEFAULT '',
                end_region    TEXT NOT NULL DEFAULT '',
                end_city      TEXT NOT NULL DEFAULT '',
                UNIQUE(start_time, end_time, type)
            );
            CREATE INDEX IF NOT EXISTS idx_movement_segments_date ON movement_segments(start_date);

            CREATE TABLE IF NOT EXISTS movement_visits (
                id            INTEGER PRIMARY KEY AUTOINCREMENT,
                start_time    TEXT NOT NULL,
                end_time      TEXT NOT NULL,
                start_date    TEXT NOT NULL,
                duration_s    INTEGER NOT NULL DEFAULT 0,
                lat           REAL NOT NULL,
                lon           REAL NOT NULL,
                semantic_type TEXT NOT NULL DEFAULT 'UNKNOWN',
                country       TEXT NOT NULL DEFAULT '',
                region        TEXT NOT NULL DEFAULT '',
                city          TEXT NOT NULL DEFAULT '',
                UNIQUE(start_time, end_time, lat, lon)
            );
            CREATE INDEX IF NOT EXISTS idx_movement_visits_date ON movement_visits(start_date);

            -- Derived on import: where most of each local day was spent.
            CREATE TABLE IF NOT EXISTS movement_days (
                date    TEXT PRIMARY KEY,
                lat     REAL NOT NULL,
                lon     REAL NOT NULL,
                country TEXT NOT NULL DEFAULT '',
                region  TEXT NOT NULL DEFAULT '',
                city    TEXT NOT NULL DEFAULT '',
                seconds INTEGER NOT NULL DEFAULT 0
            );

            -- Date ranges whose car km are not the user's own car (rental, taxi, lifts).
            CREATE TABLE IF NOT EXISTS trip_flags (
                id         INTEGER PRIMARY KEY AUTOINCREMENT,
                start_date TEXT NOT NULL,
                end_date   TEXT NOT NULL,
                note       TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS movement_places (
                id    INTEGER PRIMARY KEY AUTOINCREMENT,
                lat   REAL NOT NULL,             -- rounded to 3 decimals (~100 m)
                lon   REAL NOT NULL,
                label TEXT NOT NULL,
                UNIQUE(lat, lon)
            );

            -- Where "home" was over time (personal: user-entered, never seeded).
            -- Days spent farther than radius_km from every active home are travel.
            CREATE TABLE IF NOT EXISTS movement_homes (
                id         INTEGER PRIMARY KEY AUTOINCREMENT,
                label      TEXT NOT NULL,
                lat        REAL NOT NULL,
                lon        REAL NOT NULL,
                radius_km  REAL NOT NULL DEFAULT 30 CHECK (radius_km > 0),
                start_date TEXT,                  -- NULL = since always
                end_date   TEXT                   -- NULL = still home
            );

            -- Local usage monitoring (usage_tools.py). Never holds amounts, names,
            -- free text or coordinates; hidden from run_sql/get_schema like movement_*.
            CREATE TABLE IF NOT EXISTS ui_events (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                ts          TEXT NOT NULL,        -- UTC, seconds
                session     TEXT,                 -- random per browser tab
                kind        TEXT NOT NULL,
                page        TEXT NOT NULL,        -- route path, no query string
                target      TEXT,                 -- action/form/error slug
                ref         TEXT,                 -- previous page or error source
                duration_ms INTEGER,
                vw          INTEGER,
                vh          INTEGER,
                theme       TEXT,
                status      INTEGER
            );
            CREATE INDEX IF NOT EXISTS idx_ui_events_ts ON ui_events(ts);

            CREATE TABLE IF NOT EXISTS fuel_prices (
                month         TEXT PRIMARY KEY,  -- YYYY-MM
                eur_per_litre REAL NOT NULL CHECK (eur_per_litre > 0)
            );
        """)
        _migrate(conn)
        _seed(conn)


def _migrate(conn: sqlite3.Connection) -> None:
    """Apply additive schema migrations for existing databases."""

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

    # app_settings: encrypt any secret values still stored in plaintext
    for key in SECRET_SETTINGS:
        row = conn.execute("SELECT value FROM app_settings WHERE key = ?", (key,)).fetchone()
        if row and row[0] and not row[0].startswith(_ENC_PREFIX):
            conn.execute(
                "UPDATE app_settings SET value = ? WHERE key = ?",
                (_encrypt_secret(row[0]), key),
            )


def _seed(conn: sqlite3.Connection) -> None:
    from backend.fuel_prices_seed import FUEL_PRICES
    conn.executemany("INSERT OR IGNORE INTO fuel_prices (month, eur_per_litre) VALUES (?, ?)", FUEL_PRICES)
    for name, color, is_income, is_transfer in DEFAULT_CATEGORIES:
        conn.execute(
            "INSERT OR IGNORE INTO categories (name, color, is_income, is_transfer) VALUES (?, ?, ?, ?)",
            (name, color, int(is_income), int(is_transfer)),
        )
    for key, value in DEFAULT_SETTINGS.items():
        conn.execute(
            "INSERT OR IGNORE INTO app_settings (key, value) VALUES (?, ?)",
            (key, value),
        )


# ── App settings ───────────────────────────────────────────────────────────────

def get_setting(key: str, default: str = "") -> str:
    with get_connection() as conn:
        row = conn.execute("SELECT value FROM app_settings WHERE key = ?", (key,)).fetchone()
    if row is None:
        return default
    value = row["value"]
    return _decrypt_secret(value) if key in SECRET_SETTINGS else value


def set_setting(key: str, value: str) -> None:
    if key in SECRET_SETTINGS and value:
        value = _encrypt_secret(value)
    with get_connection() as conn:
        conn.execute(
            "INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, value),
        )


def get_base_currency() -> str:
    return get_setting("base_currency", "EUR")


# ── Sync log (auto-sync cache + status) ────────────────────────────────────────

def record_sync(integration: str, status: str, message: str = "") -> None:
    with get_connection() as conn:
        conn.execute(
            "INSERT INTO sync_log (integration, status, message, ran_at) VALUES (?, ?, ?, ?)",
            (integration, status, message, datetime.now(timezone.utc).isoformat()),
        )


def get_last_sync(integration: str, status: Optional[str] = None) -> Optional[sqlite3.Row]:
    """Most recent sync_log row for an integration, optionally filtered by status.

    The auto-sync scheduler uses the last *success* as its cache marker: a sync
    is only due when `now - last success >= interval`.
    """
    query = "SELECT * FROM sync_log WHERE integration = ?"
    params: list = [integration]
    if status:
        query += " AND status = ?"
        params.append(status)
    query += " ORDER BY id DESC LIMIT 1"
    with get_connection() as conn:
        return conn.execute(query, params).fetchone()


# ── FX rates ───────────────────────────────────────────────────────────────────

def get_fx_rates() -> list[sqlite3.Row]:
    with get_connection() as conn:
        return conn.execute("SELECT * FROM fx_rates ORDER BY currency").fetchall()


def upsert_fx_rate(currency: str, rate: float) -> None:
    now = datetime.now(timezone.utc).isoformat()
    with get_connection() as conn:
        conn.execute(
            """INSERT INTO fx_rates (currency, rate_to_base, updated_at)
               VALUES (?, ?, ?)
               ON CONFLICT(currency) DO UPDATE SET rate_to_base = excluded.rate_to_base,
                                                   updated_at   = excluded.updated_at""",
            (currency.upper(), rate, now),
        )


def get_rate(currency: str) -> float:
    base = get_base_currency().upper()
    if currency.upper() == base:
        return 1.0
    with get_connection() as conn:
        row = conn.execute(
            "SELECT rate_to_base FROM fx_rates WHERE currency = ?",
            (currency.upper(),),
        ).fetchone()
    return row["rate_to_base"] if row else 1.0


# ── Accounts ───────────────────────────────────────────────────────────────────

def get_accounts(active_only: bool = False) -> list[Account]:
    with get_connection() as conn:
        rows = conn.execute(
            "SELECT * FROM accounts" + (" WHERE active = 1" if active_only else "") + " ORDER BY account_type, name"
        ).fetchall()
    return [Account(id=r["id"], name=r["name"], currency=r["currency"],
                    account_type=r["account_type"], active=bool(r["active"])) for r in rows]


def add_account(name: str, currency: str, account_type: str) -> Account:
    with get_connection() as conn:
        cur = conn.execute(
            "INSERT INTO accounts (name, currency, account_type) VALUES (?, ?, ?)",
            (name, currency.upper(), account_type),
        )
        return Account(id=cur.lastrowid, name=name, currency=currency.upper(), account_type=account_type)


def update_account(account_id: int, name: str, currency: str, account_type: str, active: bool) -> None:
    with get_connection() as conn:
        conn.execute(
            "UPDATE accounts SET name = ?, currency = ?, account_type = ?, active = ? WHERE id = ?",
            (name, currency.upper(), account_type, int(active), account_id),
        )


# ── Balances ───────────────────────────────────────────────────────────────────

def get_balances_df():
    import pandas as pd
    with get_connection() as conn:
        return pd.read_sql_query(
            """SELECT b.id, b.date, b.amount_native, b.amount_base,
                      a.id AS account_id, a.name AS account, a.currency, a.account_type
               FROM balances b
               JOIN accounts a ON a.id = b.account_id
               ORDER BY b.date""",
            conn,
        )


def upsert_balances(rows: list[tuple[int, str, float, float]]) -> int:
    """rows: [(account_id, date, amount_native, amount_base), ...]"""
    inserted = 0
    with get_connection() as conn:
        for account_id, date, amount_native, amount_base in rows:
            cur = conn.execute(
                """INSERT INTO balances (account_id, date, amount_native, amount_base)
                   VALUES (?, ?, ?, ?)
                   ON CONFLICT(account_id, date) DO UPDATE
                       SET amount_native = excluded.amount_native,
                           amount_base   = excluded.amount_base""",
                (account_id, date, amount_native, amount_base),
            )
            inserted += cur.rowcount
    return inserted


def update_balance(balance_id: int, amount_native: float, amount_base: float) -> None:
    with get_connection() as conn:
        conn.execute(
            "UPDATE balances SET amount_native = ?, amount_base = ? WHERE id = ?",
            (amount_native, amount_base, balance_id),
        )


def delete_balance(balance_id: int) -> None:
    with get_connection() as conn:
        conn.execute("DELETE FROM balances WHERE id = ?", (balance_id,))


def has_balances() -> bool:
    with get_connection() as conn:
        return conn.execute("SELECT COUNT(*) AS n FROM balances").fetchone()["n"] > 0


# ── Transactions ───────────────────────────────────────────────────────────────

def get_transactions_df(
    account_id: Optional[int] = None,
    start: Optional[str] = None,
    end: Optional[str] = None,
):
    import pandas as pd
    conditions, params = [], []
    if account_id is not None:
        conditions.append("t.account_id = ?"); params.append(account_id)
    if start:
        conditions.append("t.date >= ?"); params.append(start)
    if end:
        conditions.append("t.date <= ?"); params.append(end)
    where = ("WHERE " + " AND ".join(conditions)) if conditions else ""
    with get_connection() as conn:
        return pd.read_sql_query(
            f"""SELECT t.id, t.date, t.value_date, t.description, t.reference,
                       t.amount, t.amount_base, t.balance, t.notes, t.category,
                       a.name AS account, a.id AS account_id
                FROM transactions t
                JOIN accounts a ON a.id = t.account_id
                {where}
                ORDER BY t.date DESC, t.id DESC""",
            conn, params=params,
        )


def insert_transactions(rows: list[dict]) -> tuple[int, int]:
    """Insert transactions. Each dict must have: account_id, date, description, amount.
    Optional: value_date, reference, amount_base, balance, notes, category."""
    inserted = skipped = 0
    with get_connection() as conn:
        for r in rows:
            cur = conn.execute(
                """INSERT OR IGNORE INTO transactions
                   (account_id, date, value_date, description, reference,
                    amount, amount_base, balance, notes, category)
                   VALUES (:account_id, :date, :value_date, :description, :reference,
                           :amount, :amount_base, :balance, :notes, :category)""",
                {
                    "account_id": r["account_id"],
                    "date": r["date"],
                    "value_date": r.get("value_date"),
                    "description": r["description"],
                    "reference": r.get("reference"),
                    "amount": r["amount"],
                    "amount_base": r.get("amount_base"),
                    "balance": r.get("balance"),
                    "notes": r.get("notes"),
                    "category": r.get("category"),
                },
            )
            if cur.rowcount:
                inserted += 1
            else:
                skipped += 1
    return inserted, skipped


def update_transaction_category(transaction_id: int, category: str | None) -> None:
    with get_connection() as conn:
        conn.execute("UPDATE transactions SET category = ? WHERE id = ?", (category or None, transaction_id))


def has_transactions() -> bool:
    with get_connection() as conn:
        return conn.execute("SELECT COUNT(*) AS n FROM transactions").fetchone()["n"] > 0


# ── Categories ─────────────────────────────────────────────────────────────────

def get_categories() -> list[Category]:
    with get_connection() as conn:
        rows = conn.execute("SELECT * FROM categories ORDER BY name").fetchall()
    return [Category(id=r["id"], name=r["name"], color=r["color"],
                     is_income=bool(r["is_income"]), is_transfer=bool(r["is_transfer"])) for r in rows]


def upsert_category(cat: Category) -> Category:
    with get_connection() as conn:
        if cat.id:
            previous = conn.execute("SELECT name FROM categories WHERE id = ?", (cat.id,)).fetchone()
            if previous is None:
                raise ValueError("Category not found")
            conn.execute(
                "UPDATE categories SET name=?, color=?, is_income=?, is_transfer=? WHERE id=?",
                (cat.name, cat.color, int(cat.is_income), int(cat.is_transfer), cat.id),
            )
            if previous["name"] != cat.name:
                for table, column in (("transactions", "category"), ("keyword_rules", "category_name"), ("budgets", "category_name")):
                    conn.execute(f"UPDATE {table} SET {column} = ? WHERE {column} = ?", (cat.name, previous["name"]))
            return cat
        else:
            cur = conn.execute(
                "INSERT INTO categories (name, color, is_income, is_transfer) VALUES (?, ?, ?, ?)",
                (cat.name, cat.color, int(cat.is_income), int(cat.is_transfer)),
            )
            return Category(id=cur.lastrowid, name=cat.name, color=cat.color,
                            is_income=cat.is_income, is_transfer=cat.is_transfer)


def delete_category(category_id: int) -> None:
    with get_connection() as conn:
        conn.execute("DELETE FROM categories WHERE id = ?", (category_id,))


def reset_default_category_colors() -> int:
    """Reset any existing category matching a DEFAULT_CATEGORIES name back to
    its default color. On-demand only — never called automatically, so
    existing user-chosen colors are never touched without asking."""
    default_colors = {name: color for name, color, _, _ in DEFAULT_CATEGORIES}
    updated = 0
    with get_connection() as conn:
        for name, color in default_colors.items():
            cur = conn.execute("UPDATE categories SET color=? WHERE name=?", (color, name))
            updated += cur.rowcount
    return updated


# ── Keyword rules ──────────────────────────────────────────────────────────────

def get_keyword_rules() -> list[KeywordRule]:
    with get_connection() as conn:
        rows = conn.execute(
            "SELECT * FROM keyword_rules ORDER BY priority DESC, keyword"
        ).fetchall()
    return [KeywordRule(id=r["id"], keyword=r["keyword"], category_name=r["category_name"],
                        match_field=r["match_field"], priority=r["priority"]) for r in rows]


def upsert_keyword_rule(rule: KeywordRule) -> KeywordRule:
    with get_connection() as conn:
        if rule.id:
            conn.execute(
                "UPDATE keyword_rules SET keyword=?, category_name=?, match_field=?, priority=? WHERE id=?",
                (rule.keyword.lower(), rule.category_name, rule.match_field, rule.priority, rule.id),
            )
            return rule
        else:
            cur = conn.execute(
                "INSERT INTO keyword_rules (keyword, category_name, match_field, priority) VALUES (?, ?, ?, ?)",
                (rule.keyword.lower(), rule.category_name, rule.match_field, rule.priority),
            )
            return KeywordRule(id=cur.lastrowid, keyword=rule.keyword.lower(),
                               category_name=rule.category_name, match_field=rule.match_field,
                               priority=rule.priority)


def delete_keyword_rule(rule_id: int) -> None:
    with get_connection() as conn:
        conn.execute("DELETE FROM keyword_rules WHERE id = ?", (rule_id,))


_DEFAULT_RULES: list[tuple[str, str, str, int]] = [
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


def seed_keyword_rules_defaults() -> tuple[int, int]:
    """Insert default keyword rules, skipping keywords that already exist."""
    inserted = skipped = 0
    with get_connection() as conn:
        existing = {row[0].lower() for row in conn.execute("SELECT keyword FROM keyword_rules").fetchall()}
        for keyword, category_name, match_field, priority in _DEFAULT_RULES:
            if keyword.lower() in existing:
                skipped += 1
            else:
                conn.execute(
                    "INSERT INTO keyword_rules (keyword, category_name, match_field, priority) VALUES (?, ?, ?, ?)",
                    (keyword, category_name, match_field, priority),
                )
                inserted += 1
    return inserted, skipped


# ── Budgets ────────────────────────────────────────────────────────────────────

def get_budgets() -> list[Budget]:
    with get_connection() as conn:
        rows = conn.execute("SELECT * FROM budgets ORDER BY category_name").fetchall()
    return [Budget(id=r["id"], category_name=r["category_name"],
                   monthly_amount=r["monthly_amount"], rollover=bool(r["rollover"]),
                   start_month=r["start_month"], active=bool(r["active"])) for r in rows]


def upsert_budget(b: Budget) -> Budget:
    """start_month is intentionally not updatable — it anchors rollover accrual.
    UNIQUE(category_name) violations propagate; the router maps them to 409."""
    with get_connection() as conn:
        if b.id:
            conn.execute(
                "UPDATE budgets SET category_name=?, monthly_amount=?, rollover=?, active=? WHERE id=?",
                (b.category_name, b.monthly_amount, int(b.rollover), int(b.active), b.id),
            )
            return b
        cur = conn.execute(
            "INSERT INTO budgets (category_name, monthly_amount, rollover, start_month, active) VALUES (?, ?, ?, ?, ?)",
            (b.category_name, b.monthly_amount, int(b.rollover), b.start_month, int(b.active)),
        )
        return Budget(id=cur.lastrowid, category_name=b.category_name,
                      monthly_amount=b.monthly_amount, rollover=b.rollover,
                      start_month=b.start_month, active=b.active)


def delete_budget(budget_id: int) -> None:
    with get_connection() as conn:
        conn.execute("DELETE FROM budgets WHERE id = ?", (budget_id,))


def get_monthly_spend_by_category(
    start_month: Optional[str] = None,
    end_month: Optional[str] = None,
    categories: Optional[list[str]] = None,
) -> dict[str, dict[str, float]]:
    """{category: {'YYYY-MM': spent}} — spending only (amount < 0, non-transfer,
    non-transfer categories), as positive base-currency floats. Months without
    spending are simply absent; callers read them as 0 via .get()."""
    excluded = get_transfer_category_names()
    conditions = ["COALESCE(amount_base, amount) < 0", "category IS NOT NULL", "date <= ?"]
    params: list = [date.today().isoformat()]
    if excluded:
        conditions.append(f"category NOT IN ({','.join('?' * len(excluded))})")
        params += list(excluded)
    if categories is not None:
        if not categories:
            return {}
        conditions.append(f"category IN ({','.join('?' * len(categories))})")
        params += categories
    if start_month:
        conditions.append("substr(date, 1, 7) >= ?"); params.append(start_month)
    if end_month:
        conditions.append("substr(date, 1, 7) <= ?"); params.append(end_month)

    with get_connection() as conn:
        rows = conn.execute(
            f"""SELECT category, substr(date, 1, 7) AS month,
                       -SUM(COALESCE(amount_base, amount)) AS spent
                FROM transactions
                WHERE {' AND '.join(conditions)}
                GROUP BY category, month""",
            params,
        ).fetchall()

    out: dict[str, dict[str, float]] = {}
    for r in rows:
        out.setdefault(r["category"], {})[r["month"]] = r["spent"]
    return out


def get_monthly_total_spend(
    start_month: Optional[str] = None,
    end_month: Optional[str] = None,
) -> dict[str, float]:
    """{'YYYY-MM': spent} across ALL spending — unlike the per-category helper,
    uncategorized (NULL-category) rows count too, since a total cap must catch
    all negative non-transfer amounts, including taxes and income reversals."""
    excluded = get_transfer_category_names()
    conditions = ["COALESCE(amount_base, amount) < 0", "date <= ?"]
    params: list = [date.today().isoformat()]
    if excluded:
        conditions.append(
            f"(category IS NULL OR category NOT IN ({','.join('?' * len(excluded))}))"
        )
        params += list(excluded)
    if start_month:
        conditions.append("substr(date, 1, 7) >= ?"); params.append(start_month)
    if end_month:
        conditions.append("substr(date, 1, 7) <= ?"); params.append(end_month)

    with get_connection() as conn:
        rows = conn.execute(
            f"""SELECT substr(date, 1, 7) AS month,
                       -SUM(COALESCE(amount_base, amount)) AS spent
                FROM transactions
                WHERE {' AND '.join(conditions)}
                GROUP BY month""",
            params,
        ).fetchall()
    return {r["month"]: r["spent"] for r in rows}


# ── Analytics helpers (used by Predictions / Goal Calculator) ──────────────────

def get_transfer_category_names() -> set[str]:
    """Returns transfer categories excluded from both incoming cash and spending."""
    with get_connection() as conn:
        rows = conn.execute(
            "SELECT name FROM categories WHERE is_transfer = 1"
        ).fetchall()
    return {r["name"] for r in rows}


def get_transaction_cash_flow_averages(months: int = 6) -> dict:
    """Comparable income/spending averages over the last completed calendar months.

    Use base currency, include uncategorized rows and zero-activity months, and
    exclude transfers. The current partial month is never treated as a full one.
    """
    from dateutil.relativedelta import relativedelta
    from statistics import median

    if months < 1:
        raise ValueError("months must be positive")
    end = date.today().replace(day=1)
    start = end - relativedelta(months=months)
    with get_connection() as conn:
        first = conn.execute("SELECT MIN(date) FROM transactions").fetchone()[0]
        if first:
            start = max(start, date.fromisoformat(first[:7] + "-01"))
        rows = conn.execute(
            """SELECT substr(t.date, 1, 7) AS month,
                      SUM(CASE WHEN COALESCE(t.amount_base,t.amount) > 0 THEN COALESCE(t.amount_base,t.amount) ELSE 0 END) AS income,
                      SUM(CASE WHEN COALESCE(t.amount_base,t.amount) < 0 THEN -COALESCE(t.amount_base,t.amount) ELSE 0 END) AS spending
               FROM transactions t
               LEFT JOIN categories c ON c.name = t.category
               WHERE t.date >= ? AND t.date < ? AND COALESCE(c.is_transfer,0) = 0
               GROUP BY month""", (start.isoformat(), end.isoformat()),
        ).fetchall()
    count = max(0, (end.year - start.year) * 12 + end.month - start.month)
    income = {r["month"]: r["income"] for r in rows}
    income_values = [income.get((start + relativedelta(months=i)).strftime("%Y-%m"), 0) for i in range(count)]
    return {
        "income": sum(income_values) / count if count else 0.0,
        "income_median": float(median(income_values)) if count else 0.0,
        "spending": sum(r["spending"] for r in rows) / count if count else 0.0,
        "months": count,
    }


def get_transaction_monthly_spend(months: int = 6) -> float:
    return get_transaction_cash_flow_averages(months)["spending"]


def get_transaction_avg_income() -> tuple[float, float]:
    averages = get_transaction_cash_flow_averages()
    return averages["income"], averages["income_median"]
