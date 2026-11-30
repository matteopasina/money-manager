/** app_settings (secrets encrypted through the SecretStore), FX rates and sync_log. */
import type { Db, Param, Statement } from "../db";
import { SECRET_MASK, SECRET_SETTINGS, type SecretStore } from "../secrets";

export { SECRET_MASK, SECRET_SETTINGS };

const SET = "INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value";

export class SettingsRepository {
  constructor(private readonly db: Db, private readonly secrets: SecretStore) {}

  async get(key: string, fallback = ""): Promise<string> {
    const value = await this.db.value<string>("SELECT value FROM app_settings WHERE key = ?", key);
    if (value === null) return fallback;
    return SECRET_SETTINGS.has(key) ? this.secrets.decrypt(value) : value;
  }

  async set(key: string, value: string): Promise<void> {
    const [sql, params] = await this.setStatement(key, value);
    await this.db.run(sql, ...params);
  }

  async setStatement(key: string, value: string): Promise<Statement> {
    if (SECRET_SETTINGS.has(key) && value) value = await this.secrets.encrypt(value);
    return [SET, [key, value]];
  }

  /** Raw stored values (secrets still encrypted): callers must mask them.
   * Internal keys (leading "_", e.g. the seed marker) are not settings. */
  async stored(): Promise<Record<string, string>> {
    const rows = await this.db.all<{ key: string; value: string }>("SELECT key, value FROM app_settings");
    return Object.fromEntries(rows.filter((r) => !r.key.startsWith("_")).map((r) => [r.key, r.value]));
  }

  baseCurrency(): Promise<string> {
    return this.get("base_currency", "EUR");
  }
}

export class FxRepository {
  constructor(private readonly db: Db, private readonly settings: SettingsRepository) {}

  all() {
    return this.db.all("SELECT currency, rate_to_base, updated_at FROM fx_rates ORDER BY currency");
  }

  async upsert(currency: string, rate: number, updatedAt: string): Promise<void> {
    await this.db.run(
      `INSERT INTO fx_rates (currency, rate_to_base, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(currency) DO UPDATE SET rate_to_base = excluded.rate_to_base,
                                           updated_at   = excluded.updated_at`,
      currency.toUpperCase(), rate, updatedAt);
  }

  /** Base-currency units per 1 `currency` (1.0 when unknown). */
  async rate(currency: string): Promise<number> {
    if (currency.toUpperCase() === (await this.settings.baseCurrency()).toUpperCase()) return 1;
    return (await this.db.value<number>("SELECT rate_to_base FROM fx_rates WHERE currency = ?", currency.toUpperCase())) ?? 1;
  }
}

export interface SyncLogRow {
  id: number;
  integration: string;
  status: string;
  message: string;
  ran_at: string;
}

/** Auto-sync history; the last *success* is the scheduler's cache marker. */
export class SyncLogRepository {
  constructor(private readonly db: Db) {}

  async record(integration: string, status: string, message: string, ranAt: string): Promise<void> {
    await this.db.run("INSERT INTO sync_log (integration, status, message, ran_at) VALUES (?, ?, ?, ?)",
      integration, status, message, ranAt);
  }

  last(integration: string, status?: string): Promise<SyncLogRow | null> {
    let sql = "SELECT * FROM sync_log WHERE integration = ?";
    const params: Param[] = [integration];
    if (status) {
      sql += " AND status = ?";
      params.push(status);
    }
    return this.db.first<SyncLogRow>(`${sql} ORDER BY id DESC LIMIT 1`, ...params);
  }
}
