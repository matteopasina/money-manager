/** The local runtime: the same Container as the Worker, over a local SQLite
 * file, with the Fernet key in a 0600 file beside it. */
import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ZonedClock } from "../clock";
import type { Env, Ports } from "../context";
import { FetchHttpClient } from "../http";
import { BinanceRestClient } from "../integrations/binance";
import { HttpLlmClient } from "../llm";
import { webCryptoRs256 } from "../rs256";
import { FernetSecretStore } from "../secrets";
import { LocalD1 } from "./sqlite";

/** backend/ (this file is bundled to backend/dist/). */
export const BACKEND = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The key file beside the database: created on first use (0600), so a copied database alone is unreadable. */
function fernetKey(dbPath: string): string {
  const path = `${dbPath}.key`;
  if (!existsSync(path)) {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const key = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_");
    writeFileSync(path, key, { mode: 0o600, flag: "wx" });
    chmodSync(path, 0o600);
  }
  return readFileSync(path, "utf8").trim();
}

export interface Local {
  env: Env;
  ports: () => Ports;
  dbPath: string;
  migrated: string[];
}

export function openLocal(dbPath = process.env.DB_PATH || "finances.db"): Local {
  dbPath = resolve(dbPath);
  const d1 = new LocalD1(dbPath);
  const migrations = readdirSync(join(BACKEND, "migrations")).filter((f) => f.endsWith(".sql"))
    .map((name) => ({ name, sql: readFileSync(join(BACKEND, "migrations", name), "utf8") }));
  const migrated = d1.migrate(migrations);
  const http = new FetchHttpClient();
  const secrets = new FernetSecretStore(fernetKey(dbPath));
  const timeZone = process.env.TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const geodata = join(BACKEND, "geodata");
  const resources = {
    readBytes: async (name: string) => (existsSync(join(geodata, name)) ? new Uint8Array(readFileSync(join(geodata, name))) : null),
  };
  const env = { DB: d1 as unknown as D1Database, TIMEZONE: timeZone, ALLOW_UNAUTHENTICATED: "true" } as Env;
  const ports = (): Ports => {
    const clock = new ZonedClock(timeZone);
    return {
      clock, secrets, http, llm: new HttpLlmClient(http), rs256: webCryptoRs256, resources,
      binanceClient: (key, secret) => new BinanceRestClient(http, clock, key, secret),
      sleep: (s) => new Promise((done) => setTimeout(done, s * 1000)),
    };
  };
  return { env, ports, dbPath, migrated };
}
