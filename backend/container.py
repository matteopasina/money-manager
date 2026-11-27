"""Composition root: builds the app's dependencies once, from Settings."""
from __future__ import annotations

from backend.config import Settings
from backend.db.connection import Database
from backend.db.migrations import migrate
from backend.db.repositories.accounts import AccountRepository
from backend.db.repositories.balances import BalanceRepository
from backend.db.repositories.budgets import BudgetRepository
from backend.db.repositories.categories import CategoryRepository
from backend.db.repositories.settings import FxRepository, SettingsRepository, SyncLogRepository
from backend.db.repositories.transactions import TransactionRepository
from backend.db.seed import seed
from backend.infra import SystemClock
from backend.ports import Clock
from backend.security.secrets import FernetSecretStore, SecretStore


class Container:
    def __init__(self, settings: Settings, *, clock: Clock | None = None, secrets: SecretStore | None = None):
        self.settings = settings
        self.clock = clock or SystemClock()
        self.secrets = secrets or FernetSecretStore(settings.key_path)
        self.database = db = Database(settings.db_path)
        self.accounts = AccountRepository(db)
        self.balances = BalanceRepository(db)
        self.transactions = TransactionRepository(db)
        self.categories = CategoryRepository(db)
        self.budgets = BudgetRepository(db)
        self.app_settings = SettingsRepository(db, self.secrets)
        self.fx = FxRepository(db, self.app_settings)
        self.sync_log = SyncLogRepository(db)

    def init_db(self) -> None:
        """Create or upgrade the schema and seed defaults (idempotent)."""
        with self.database.connect() as conn:
            migrate(conn, self.secrets)
            seed(conn)
