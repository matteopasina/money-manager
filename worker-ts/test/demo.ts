/** The golden-test demo DB (scripts/export_ts_fixture.py: synthetic data,
 * "today" frozen at 2026-11-15) and the app wired to it. */
import { applyD1Migrations, env } from "cloudflare:test";
import { createApp } from "../src/app";
import { ZonedClock } from "../src/clock";
import fixture from "./fixtures/demo.json";

declare global {
  namespace Cloudflare {
    interface Env {
      DB: D1Database;
      TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
    }
  }
}

export const FROZEN_NOW = new Date(`${fixture.frozen_now.replace(" ", "T")}Z`);

export const app = createApp({
  // The Python goldens run with the local SystemClock: UTC "now", local date = UTC date.
  clock: () => new ZonedClock("UTC", FROZEN_NOW),
  authorise: async () => true,
});

let migrated = false;

/** A fresh copy of the demo DB: schema once, then every table emptied and refilled. */
export async function loadDemo(): Promise<void> {
  if (!migrated) {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
    migrated = true;
  }
  const tables = (await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations'",
  ).all<{ name: string }>()).results.map((r) => r.name);
  const reset = ["PRAGMA defer_foreign_keys = true", ...tables.map((t) => `DELETE FROM "${t}"`), "DELETE FROM sqlite_sequence"];
  await env.DB.batch([...reset, ...fixture.statements.slice(1)].map((s) => env.DB.prepare(s)));
}

/** A request through the whole app, as the Python TestClient makes it. */
export function call(method: string, url: string, json?: unknown): Promise<Response> {
  const init: RequestInit = { method };
  if (json !== undefined) {
    init.body = JSON.stringify(json);
    init.headers = { "content-type": "application/json" };
  }
  return Promise.resolve(app.request(url, init, env));
}

export async function asSnapshot(r: Response) {
  const ctype = r.headers.get("content-type") ?? "";
  const body = ctype.startsWith("application/json") ? await r.json() : await r.text();
  return { status: r.status, content_type: ctype, body };
}

/** json.dumps(value, sort_keys=True): the labels the Python write flows record. */
export function pyJson(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return `[${value.map(pyJson).join(", ")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as object).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}: ${pyJson(v)}`).join(", ")}}`;
  }
  return JSON.stringify(value);
}
