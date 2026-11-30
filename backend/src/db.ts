/** Thin helpers over the D1 binding. All SQL lives in src/repositories/. */
export type Row = Record<string, unknown>;
export type Param = string | number | boolean | null;
export type Statement = [sql: string, params: Param[]];

export const MAX_PARAMS = 100;   // D1's bound-parameter limit per statement
const BATCH_SIZE = 500;
const INSERT_VALUES = /^(\s*INSERT\s+(?:OR\s+\w+\s+)?INTO\s+[\w"]+\s*\([^)]*\)\s*VALUES\s*)(\(\s*\?(?:\s*,\s*\?)*\s*\))(\s*(?:ON\s+CONFLICT\b[\s\S]*)?)$/i;

/** `INSERT ... VALUES (?, ?)` × N rows as few multi-row INSERTs as the
 * parameter limit allows (D1 counts statements, not rows, against the
 * per-request query limit). SQLite applies OR IGNORE / ON CONFLICT row by row,
 * so the result is the same as N single-row statements. */
export function multiRow(sql: string, rows: Param[][]): Statement[] {
  const m = INSERT_VALUES.exec(sql);
  if (!m) return rows.map((r) => [sql, r]);
  const width = (m[2].match(/\?/g) ?? []).length;
  const per = Math.max(1, Math.floor(MAX_PARAMS / width));
  const out: Statement[] = [];
  for (let i = 0; i < rows.length; i += per) {
    const chunk = rows.slice(i, i + per);
    out.push([m[1] + Array(chunk.length).fill(m[2]).join(", ") + m[3], chunk.flat()]);
  }
  return out;
}

export class Db {
  constructor(readonly d1: D1Database) {}

  async all<T = Row>(sql: string, ...params: Param[]): Promise<T[]> {
    const { results } = await this.d1.prepare(sql).bind(...params).all<T>();
    return results;
  }

  async first<T = Row>(sql: string, ...params: Param[]): Promise<T | null> {
    return (await this.d1.prepare(sql).bind(...params).first<T>()) ?? null;
  }

  /** The first column of the first row (COUNT(*), MIN(date)…). */
  async value<T = unknown>(sql: string, ...params: Param[]): Promise<T | null> {
    const rows = await this.d1.prepare(sql).bind(...params).raw<T[]>();
    return rows.length ? (rows[0][0] ?? null) : null;
  }

  /** Rows as arrays, in column order. */
  async raw<T extends unknown[] = unknown[]>(sql: string, ...params: Param[]): Promise<T[]> {
    return this.d1.prepare(sql).bind(...params).raw<T>() as Promise<T[]>;
  }

  async run(sql: string, ...params: Param[]): Promise<D1Result> {
    return this.d1.prepare(sql).bind(...params).run();
  }

  /** Statements atomically (one D1 batch); returns the total rows changed. */
  async batch(statements: Statement[]): Promise<number> {
    if (!statements.length) return 0;
    if (statements.length > BATCH_SIZE) throw new Error(`batch of ${statements.length} statements exceeds ${BATCH_SIZE}`);
    const results = await this.d1.batch(statements.map(([sql, params]) => this.d1.prepare(sql).bind(...params)));
    return results.reduce((n, r) => n + (r.meta.changes ?? 0), 0);
  }

  /** executemany: one SQL × many rows, packed into multi-row INSERTs where possible. */
  executeMany(sql: string, rows: Param[][]): Promise<number> {
    return this.batch(multiRow(sql, rows));
  }

  /** Several executemany's in one atomic batch (Database.batch in Python). */
  batchMany(groups: [string, Param[][]][]): Promise<number> {
    return this.batch(groups.flatMap(([sql, rows]) => multiRow(sql, rows)));
  }
}

export const placeholders = (n: number): string => Array(n).fill("?").join(",");

/** SQLite constraint failures come back as an Error whose message names the constraint. */
export const isConstraint = (err: unknown, fragment = ""): boolean =>
  err instanceof Error && /constraint/i.test(err.message) && err.message.includes(fragment);
