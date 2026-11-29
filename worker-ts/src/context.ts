/** The composition root (port of backend/container.py): everything a request
 * needs, built from the Worker env and the platform adapters. */
import type { Clock } from "./clock";
import { Db } from "./db";
import type { HttpClient } from "./http";
import { BinanceIntegration, type BinanceClientFactory } from "./integrations/binance";
import { BBVA, EnableBankingClient, EnableBankingIntegration, REVOLUT } from "./integrations/enableBanking";
import { IBFlexIntegration } from "./integrations/ibFlex";
import { MsftPositions } from "./integrations/msft";
import type { LlmClient } from "./llm";
import { AccountRepository } from "./repositories/accounts";
import { BalanceRepository } from "./repositories/balances";
import { BudgetRepository } from "./repositories/budgets";
import { CategoryRepository } from "./repositories/categories";
import { MovementRepository } from "./repositories/movements";
import { FxRepository, SettingsRepository, SyncLogRepository } from "./repositories/settings";
import { TransactionRepository } from "./repositories/transactions";
import { UsageRepository } from "./repositories/usage";
import type { Rs256Signer } from "./rs256";
import type { SecretStore } from "./secrets";
import type { ResourceLoader } from "./resources";
import { SyncService } from "./services/sync";

export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
  TIMEZONE?: string;
  FERNET_KEY?: string;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  /** "true" only for `wrangler dev` on your own machine. */
  ALLOW_UNAUTHENTICATED?: string;
}

/** The platform adapters (ports): real ones in index.ts, fakes in tests. */
export interface Ports {
  clock: Clock;
  secrets: SecretStore;
  http: HttpClient;
  llm: LlmClient;
  rs256: Rs256Signer;
  binanceClient: BinanceClientFactory;
  resources: ResourceLoader;
  /** time.sleep(seconds) between retries. */
  sleep: (seconds: number) => Promise<void>;
}

export class Container {
  readonly db: Db;
  readonly clock: Clock;
  readonly secrets: SecretStore;
  readonly http: HttpClient;
  readonly llm: LlmClient;
  readonly rs256: Rs256Signer;
  readonly binanceClient: BinanceClientFactory;
  readonly resources: ResourceLoader;
  readonly sleep: (seconds: number) => Promise<void>;
  readonly accounts: AccountRepository;
  readonly balances: BalanceRepository;
  readonly categories: CategoryRepository;
  readonly transactions: TransactionRepository;
  readonly budgets: BudgetRepository;
  readonly settings: SettingsRepository;
  readonly fx: FxRepository;
  readonly syncLog: SyncLogRepository;
  readonly movements: MovementRepository;
  readonly usage: UsageRepository;
  readonly ib: IBFlexIntegration;
  readonly binance: BinanceIntegration;
  readonly banks: Record<string, EnableBankingIntegration>;
  readonly msft: MsftPositions;
  readonly sync: SyncService;

  constructor(d1: D1Database, ports: Ports) {
    this.db = new Db(d1);
    ({ clock: this.clock, secrets: this.secrets, http: this.http, llm: this.llm, rs256: this.rs256,
      binanceClient: this.binanceClient, resources: this.resources, sleep: this.sleep } = ports);
    this.accounts = new AccountRepository(this.db);
    this.balances = new BalanceRepository(this.db);
    this.categories = new CategoryRepository(this.db);
    this.transactions = new TransactionRepository(this.db);
    this.budgets = new BudgetRepository(this.db);
    this.settings = new SettingsRepository(this.db, this.secrets);
    this.fx = new FxRepository(this.db, this.settings);
    this.syncLog = new SyncLogRepository(this.db);
    this.movements = new MovementRepository(this.db);
    this.usage = new UsageRepository(this.db);
    const eb = new EnableBankingClient(this);
    this.ib = new IBFlexIntegration(this);
    this.binance = new BinanceIntegration(this);
    this.banks = { revolut: new EnableBankingIntegration(REVOLUT, this, eb), bbva: new EnableBankingIntegration(BBVA, this, eb) };
    this.msft = new MsftPositions(this);
    // Scheduler order: also the order shown in Connections.
    this.sync = new SyncService(this, [this.ib, this.binance, this.banks.revolut, this.banks.bbva, this.msft]);
  }
}

export type AppEnv = { Bindings: Env; Variables: { c: Container } };
