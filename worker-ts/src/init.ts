/** Once per isolate: seed the defaults when they changed and encrypt secrets
 * imported in plaintext (port of Container.init_db on D1 + the seed marker),
 * then purge old usage events. */
import type { Container } from "./context";
import { DEFAULT_CATEGORIES, DEFAULT_SETTINGS, FUEL_PRICES, SEED_VERSION } from "./generated/seed";
import { SECRET_SETTINGS } from "./secrets";
import { purgeOld } from "./services/usage";

export const SEED_MARKER = "_seed_version";

export async function seed(c: Container): Promise<void> {
  // Only the missing categories: an ignored multi-row INSERT still consumes AUTOINCREMENT ids on D1.
  const existing = new Set((await c.db.raw<[string]>("SELECT name FROM categories")).map((r) => r[0]));
  const missing = DEFAULT_CATEGORIES.filter(([name]) => !existing.has(name));
  await c.db.batchMany([
    ["INSERT OR IGNORE INTO fuel_prices (month, eur_per_litre) VALUES (?, ?)", FUEL_PRICES],
    ["INSERT OR IGNORE INTO categories (name, color, is_income, is_transfer) VALUES (?, ?, ?, ?)",
      missing.map(([n, col, inc, tr]) => [n, col, inc ? 1 : 0, tr ? 1 : 0])],
    ["INSERT OR IGNORE INTO app_settings (key, value) VALUES (?, ?)", Object.entries(DEFAULT_SETTINGS)],
  ]);
}

export async function encryptPlaintextSecrets(c: Container): Promise<void> {
  for (const key of SECRET_SETTINGS) {
    const value = await c.db.value<string>("SELECT value FROM app_settings WHERE key = ?", key);
    if (value && !c.secrets.isEncrypted(value)) {
      await c.db.run("UPDATE app_settings SET value = ? WHERE key = ?", await c.secrets.encrypt(value), key);
    }
  }
}

export async function initDb(c: Container): Promise<void> {
  const current = await c.db.value<string>("SELECT value FROM app_settings WHERE key = ?", SEED_MARKER);
  if (current !== SEED_VERSION) {
    await encryptPlaintextSecrets(c);
    await seed(c);
    await c.db.run("INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)", SEED_MARKER, SEED_VERSION);
  }
  await purgeOld(c);
}
