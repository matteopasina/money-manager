/** The composition root (port of backend/container.py): everything a request
 * needs, built from the Worker env. */
import type { Clock } from "./clock";
import { Db } from "./db";
import { AccountRepository } from "./repositories/accounts";
import { BalanceRepository } from "./repositories/balances";
import { CategoryRepository } from "./repositories/categories";
import { FxRepository, SettingsRepository } from "./repositories/settings";
import { TransactionRepository } from "./repositories/transactions";

export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
  TIMEZONE?: string;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  /** "true" only for `wrangler dev` on your own machine. */
  ALLOW_UNAUTHENTICATED?: string;
}

export class Container {
  readonly db: Db;
  readonly accounts: AccountRepository;
  readonly balances: BalanceRepository;
  readonly categories: CategoryRepository;
  readonly transactions: TransactionRepository;
  readonly settings: SettingsRepository;
  readonly fx: FxRepository;

  constructor(d1: D1Database, readonly clock: Clock) {
    this.db = new Db(d1);
    this.accounts = new AccountRepository(this.db);
    this.balances = new BalanceRepository(this.db);
    this.categories = new CategoryRepository(this.db);
    this.transactions = new TransactionRepository(this.db);
    this.settings = new SettingsRepository(this.db);
    this.fx = new FxRepository(this.db, this.settings);
  }
}

export type AppEnv = { Bindings: Env; Variables: { c: Container } };
