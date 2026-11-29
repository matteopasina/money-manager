/** Thin helpers over the D1 binding. All SQL lives in src/repositories/. */
export type Row = Record<string, unknown>;
export type Param = string | number | boolean | null;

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
    const row = await this.d1.prepare(sql).bind(...params).raw<T[]>();
    return row.length ? (row[0][0] ?? null) : null;
  }

  async run(sql: string, ...params: Param[]): Promise<D1Result> {
    return this.d1.prepare(sql).bind(...params).run();
  }

  /** Several statements, atomically (one D1 round trip). */
  async batch(statements: [string, Param[]][]): Promise<D1Result[]> {
    if (!statements.length) return [];
    return this.d1.batch(statements.map(([sql, params]) => this.d1.prepare(sql).bind(...params)));
  }
}

export const placeholders = (n: number): string => Array(n).fill("?").join(",");

/** SQLite constraint failures come back as an Error whose message names the constraint. */
export const isConstraint = (err: unknown, fragment = ""): boolean =>
  err instanceof Error && /constraint/i.test(err.message) && err.message.includes(fragment);
