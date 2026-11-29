/** app_settings, FX rates and sync_log. Secret values stay encrypted here:
 * decryption arrives with the integrations (Fernet over WebCrypto). */
import type { Db } from "../db";

export const SECRET_SETTINGS = new Set(["enablebanking_private_key", "binance_api_secret", "ib_token", "llm_api_key"]);
export const SECRET_MASK = "__secret__";

const SET = "INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value";

export class SettingsRepository {
  constructor(private readonly db: Db) {}

  /** Plain (non-secret) settings only, for now. */
  async get(key: string, fallback = ""): Promise<string> {
    if (SECRET_SETTINGS.has(key)) throw new Error(`secret setting ${key} needs the SecretStore (not ported yet)`);
    return (await this.db.value<string>("SELECT value FROM app_settings WHERE key = ?", key)) ?? fallback;
  }

  async setPlain(key: string, value: string): Promise<void> {
    if (SECRET_SETTINGS.has(key)) throw new Error(`secret setting ${key} needs the SecretStore (not ported yet)`);
    await this.db.run(SET, key, value);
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
