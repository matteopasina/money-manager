/** A local database filled with the invented demo data the tests use (for
 * trying the app, screenshots and UI reviews: never your own data).
 *
 *   npm run demo-db -- /tmp/fuoco-demo.db
 *   DB_PATH=/tmp/fuoco-demo.db npm run local
 */
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { BACKEND, openLocal } from "./runtime";

const path = process.argv[2];
if (!path || basename(path) === "finances.db") throw new Error("Give a throwaway path, never finances.db");
if (existsSync(path)) throw new Error(`${path} already exists: delete it first or pick another path`);
const fixture = JSON.parse(readFileSync(join(BACKEND, "test", "fixtures", "demo.json"), "utf8"));
const local = openLocal(path);
const db = (local.env.DB as unknown as { sqlite: import("node:sqlite").DatabaseSync }).sqlite;
db.exec("BEGIN");
for (const statement of fixture.statements) db.exec(statement);
db.exec("COMMIT");
console.log(`demo database ready at ${local.dbPath} (${fixture.statements.length} statements, "today" in the data is ${fixture.frozen_now.slice(0, 10)})`);
