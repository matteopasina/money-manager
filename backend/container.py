"""Composition root: builds the app's dependencies once, from Settings."""
from __future__ import annotations

from backend.config import Settings
from backend.db.connection import Database
from backend.db.migrations import encrypt_plaintext_secrets, migrate
from backend.db.repositories.accounts import AccountRepository
from backend.db.repositories.balances import BalanceRepository
from backend.db.repositories.budgets import BudgetRepository
from backend.db.repositories.categories import CategoryRepository
from backend.db.repositories.movements import MovementRepository
from backend.db.repositories.settings import FxRepository, SettingsRepository, SyncLogRepository
from backend.db.repositories.transactions import TransactionRepository
from backend.db.repositories.usage import UsageRepository
from backend.db.seed import seed
from backend.infra import LiteLlmClient, LocalHttpClient, SystemClock, ThreadSyncScheduler, pyjwt_rs256, python_binance_client
from backend.ports import BinanceClientFactory, Clock, HttpClient, LlmClient, Rs256Signer, SyncScheduler
from backend.security.secrets import FernetSecretStore, SecretStore


class Container:
    """Local defaults for every port; the Cloudflare Worker (backend/cloudflare/)
    passes its own database, HTTP client, secrets, LLM and Binance adapters."""

    def __init__(self, settings: Settings, *, clock: Clock | None = None, secrets: SecretStore | None = None,
                 http: HttpClient | None = None, database: Database | None = None, llm: LlmClient | None = None,
                 binance_client: BinanceClientFactory | None = None, sync_scheduler: SyncScheduler | None = None,
                 rs256: Rs256Signer | None = None):
        self.settings = settings
        self.clock = clock or SystemClock()
        self.http = http or LocalHttpClient()
        self.secrets = secrets or FernetSecretStore(settings.key_path)
        self.llm = llm or LiteLlmClient()
        self.binance_client = binance_client or python_binance_client
        self.rs256 = rs256 or pyjwt_rs256
        self.database = db = database or Database(settings.db_path)
        self.accounts = AccountRepository(db)
        self.balances = BalanceRepository(db)
        self.transactions = TransactionRepository(db)
        self.categories = CategoryRepository(db)
        self.budgets = BudgetRepository(db)
        self.app_settings = SettingsRepository(db, self.secrets)
        self.fx = FxRepository(db, self.app_settings)
        self.sync_log = SyncLogRepository(db)
        self.movements = MovementRepository(db)
        self.usage = UsageRepository(db)

        from backend.integrations.binance import BinanceIntegration
        from backend.integrations.enable_banking import BBVA, REVOLUT, EnableBankingClient, EnableBankingIntegration
        from backend.integrations.ib_flex import IBFlexIntegration
        from backend.integrations.msft import MsftPositions
        from backend.services.sync import SyncService
        eb = EnableBankingClient(self)
        self.ib = IBFlexIntegration(self)
        self.binance = BinanceIntegration(self)
        self.banks = {bank.id: EnableBankingIntegration(bank, self, eb) for bank in (REVOLUT, BBVA)}
        self.msft = MsftPositions(self)
        # Scheduler order: also the order shown in Connections.
        self.sync = SyncService(self, [self.ib, self.binance, self.banks["revolut"], self.banks["bbva"], self.msft])
        self.sync_scheduler: SyncScheduler = sync_scheduler or ThreadSyncScheduler(self.sync.run_all)

    def init_db(self) -> None:
        """Create or upgrade the schema and seed defaults (idempotent)."""
        with self.database.connect() as conn:
            if self.database.applies_migrations:
                migrate(conn, self.secrets)
            else:   # D1: schema from wrangler migrations; still encrypt secrets imported in plaintext
                encrypt_plaintext_secrets(conn, self.secrets)
            seed(conn)
