/** A local database's rows as SQL that `wrangler d1 execute` accepts: no
 * schema (D1 gets it from migrations/), tables in migration order so parents
 * load before children. The dump holds all the data, location history
 * included: keep it out of git and delete it after the import.
 *
 *   npm run export-sql -- ../finances.db /tmp/fuoco-export.sql
 *   npx wrangler d1 execute fuoco --remote --file /tmp/fuoco-export.sql
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BACKEND } from "./runtime";

const [source, out] = process.argv.slice(2);
if (!source || !out?.endsWith(".sql")) throw new Error("Usage: npm run export-sql -- SOURCE.db OUT.sql");
const schema = readdirSync(join(BACKEND, "migrations")).filter((f) => f.endsWith(".sql")).sort()
  .map((f) => readFileSync(join(BACKEND, "migrations", f), "utf8")).join("\n");
const wanted = [...schema.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map((m) => m[1]);
const db = new DatabaseSync(source, { readOnly: true });
const present = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name));
const literal = (v: unknown): string => (v === null ? "NULL" : typeof v === "number" || typeof v === "bigint" ? String(v)
  : v instanceof Uint8Array ? `X'${Buffer.from(v).toString("hex")}'` : `'${String(v).replace(/'/g, "''")}'`);
const lines = ["PRAGMA defer_foreign_keys = true;"];
for (const table of wanted.filter((t) => present.has(t))) {
  const stmt = db.prepare(`SELECT * FROM "${table}"`);
  const columns = stmt.columns().map((c) => `"${c.name}"`).join(", ");
  for (const row of stmt.iterate() as Iterable<Record<string, unknown>>) {
    lines.push(`INSERT OR REPLACE INTO "${table}" (${columns}) VALUES (${Object.values(row).map(literal).join(", ")});`);
  }
}
writeFileSync(out, `${lines.join("\n")}\n`, { mode: 0o600 });
console.log(`${lines.length - 1} rows → ${out}`);
