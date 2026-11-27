"""Current schema, as one script. It is migration 1 (db/migrations.py) and
the SQL a D1 migration file will hold. The text is stored verbatim by SQLite
and shown by get_schema, so keep its formatting.
"""

SCHEMA = """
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
        """
