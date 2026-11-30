/** The D1 binding's surface over a local SQLite file (node:sqlite), so the
 * local server runs the exact code the Worker runs. */
import { DatabaseSync, type StatementSync } from "node:sqlite";

type Value = string | number | null | Uint8Array;

/** D1 reports SQLite errors as "D1_ERROR: <message>: SQLITE_<CODE>"; the app only reads the message. */
const d1Error = (err: unknown) => new Error(`D1_ERROR: ${(err as Error).message}`);
const params = (values: unknown[]): Value[] => values.map((v) => (typeof v === "boolean" ? (v ? 1 : 0) : v === undefined ? null : v as Value));

class Statement {
  constructor(private readonly db: LocalD1, readonly sql: string, readonly values: Value[] = []) {}

  bind(...values: unknown[]): Statement {
    return new Statement(this.db, this.sql, params(values));
  }

  private prepared(): StatementSync {
    try {
      return this.db.sqlite.prepare(this.sql);
    } catch (err) {
      throw d1Error(err);
    }
  }

  async all<T>() {
    try {
      return { results: this.prepared().all(...this.values) as T[], success: true, meta: {} };
    } catch (err) {
      throw d1Error(err);
    }
  }

  async first<T>(column?: string): Promise<T | null> {
    try {
      const row = this.prepared().get(...this.values) as Record<string, unknown> | undefined;
      if (!row) return null;
      return (column ? row[column] : row) as T;
    } catch (err) {
      throw d1Error(err);
    }
  }

  async raw<T>(options?: { columnNames?: boolean }): Promise<T[]> {
    try {
      const stmt = this.prepared();
      stmt.setReturnArrays(true);
      const rows = stmt.all(...this.values) as T[];
      return options?.columnNames ? [stmt.columns().map((c) => c.name) as T, ...rows] : rows;
    } catch (err) {
      throw d1Error(err);
    }
  }

  async run() {
    return this.runSync();
  }

  runSync() {
    try {
      const r = this.prepared().run(...this.values);
      return { success: true, results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
    } catch (err) {
      throw d1Error(err);
    }
  }
}

export class LocalD1 {
  readonly sqlite: DatabaseSync;

  constructor(path: string) {
    this.sqlite = new DatabaseSync(path);
    this.sqlite.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  }

  prepare(sql: string): Statement {
    return new Statement(this, sql);
  }

  /** All or nothing, like D1's batch(). */
  async batch(statements: Statement[]) {
    this.sqlite.exec("BEGIN");
    try {
      const out = statements.map((s) => s.runSync());
      this.sqlite.exec("COMMIT");
      return out;
    } catch (err) {
      this.sqlite.exec("ROLLBACK");
      throw err;
    }
  }

  async exec(sql: string) {
    this.sqlite.exec(sql);
    return { count: 0, duration: 0 };
  }

  /** Apply migrations/*.sql not applied yet, recorded like wrangler does (d1_migrations). */
  migrate(files: { name: string; sql: string }[]): string[] {
    this.sqlite.exec(`CREATE TABLE IF NOT EXISTS d1_migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
    const done = new Set((this.sqlite.prepare("SELECT name FROM d1_migrations").all() as { name: string }[]).map((r) => r.name));
    const applied: string[] = [];
    for (const f of files.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (done.has(f.name)) continue;
      this.sqlite.exec("BEGIN");
      try {
        this.sqlite.exec(f.sql);
        this.sqlite.prepare("INSERT INTO d1_migrations (name) VALUES (?)").run(f.name);
        this.sqlite.exec("COMMIT");
      } catch (err) {
        this.sqlite.exec("ROLLBACK");
        throw err;
      }
      applied.push(f.name);
    }
    return applied;
  }
}
