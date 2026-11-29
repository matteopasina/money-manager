"""app_settings (secrets encrypted through the SecretStore), FX rates and sync_log."""
from __future__ import annotations

from backend.db.connection import Database
from backend.security.secrets import SECRET_SETTINGS, SecretStore

_SET = "INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"


class SettingsRepository:
    def __init__(self, db: Database, secrets: SecretStore):
        self.db = db
        self.secrets = secrets

    def get(self, key: str, default: str = "") -> str:
        with self.db.connect() as conn:
            row = conn.execute("SELECT value FROM app_settings WHERE key = ?", (key,)).fetchone()
        if row is None:
            return default
        return self.secrets.decrypt(row["value"]) if key in SECRET_SETTINGS else row["value"]

    def set(self, key: str, value: str) -> None:
        self.db.batch([self.set_statement(key, value)])

    def set_statement(self, key: str, value: str) -> tuple[str, list]:
        if key in SECRET_SETTINGS and value:
            value = self.secrets.encrypt(value)
        return _SET, [(key, value)]

    def stored(self) -> dict[str, str]:
        """Raw stored values (secrets still encrypted) — callers must mask them.
        Internal keys (leading "_", e.g. the seed marker) are not settings."""
        with self.db.connect() as conn:
            return {r["key"]: r["value"] for r in conn.execute("SELECT key, value FROM app_settings")
                    if not r["key"].startswith("_")}

    def base_currency(self) -> str:
        return self.get("base_currency", "EUR")


class FxRepository:
    def __init__(self, db: Database, settings: SettingsRepository):
        self.db = db
        self.settings = settings

    def all(self) -> list[dict]:
        with self.db.connect() as conn:
            return [dict(r) for r in conn.execute("SELECT currency, rate_to_base, updated_at FROM fx_rates ORDER BY currency")]

    def upsert(self, currency: str, rate: float, updated_at: str) -> None:
        with self.db.connect() as conn:
            conn.execute(
                """INSERT INTO fx_rates (currency, rate_to_base, updated_at) VALUES (?, ?, ?)
                   ON CONFLICT(currency) DO UPDATE SET rate_to_base = excluded.rate_to_base,
                                                       updated_at   = excluded.updated_at""",
                (currency.upper(), rate, updated_at))

    def rate(self, currency: str) -> float:
        """Base-currency units per 1 `currency` (1.0 when unknown)."""
        if currency.upper() == self.settings.base_currency().upper():
            return 1.0
        with self.db.connect() as conn:
            row = conn.execute("SELECT rate_to_base FROM fx_rates WHERE currency = ?", (currency.upper(),)).fetchone()
        return row["rate_to_base"] if row else 1.0


class SyncLogRepository:
    """Auto-sync history; the last *success* is the scheduler's cache marker."""

    def __init__(self, db: Database):
        self.db = db

    def record(self, integration: str, status: str, message: str, ran_at: str) -> None:
        with self.db.connect() as conn:
            conn.execute("INSERT INTO sync_log (integration, status, message, ran_at) VALUES (?, ?, ?, ?)",
                         (integration, status, message, ran_at))

    def last(self, integration: str, status: str | None = None) -> dict | None:
        query, params = "SELECT * FROM sync_log WHERE integration = ?", [integration]
        if status:
            query += " AND status = ?"
            params.append(status)
        with self.db.connect() as conn:
            row = conn.execute(query + " ORDER BY id DESC LIMIT 1", params).fetchone()
        return dict(row) if row else None
