/** ui_events: local usage monitoring. Hidden from run_sql/get_schema. */
import type { Db, Param } from "../db";

const INSERT = "INSERT INTO ui_events (ts, session, kind, page, target, ref, duration_ms, vw, vh, theme, status) VALUES (?,?,?,?,?,?,?,?,?,?,?)";
const PURGE = "DELETE FROM ui_events WHERE ts < ?";

export interface UsageRow {
  ts: string;
  session: string | null;
  kind: string;
  page: string;
  target: string | null;
  ref: string | null;
  duration_ms: number | null;
  vw: number | null;
  theme: string | null;
  status: number | null;
}

export class UsageRepository {
  constructor(private readonly db: Db) {}

  /** Store events and drop those older than `purgeBefore`, atomically. */
  async add(rows: Param[][], purgeBefore: string): Promise<void> {
    await this.db.batchMany([[INSERT, rows], [PURGE, [[purgeBefore]]]]);
  }

  async purge(before: string): Promise<number> {
    return (await this.db.run(PURGE, before)).meta.changes;
  }

  async clear(): Promise<number> {
    return (await this.db.run("DELETE FROM ui_events")).meta.changes;
  }

  since(ts: string): Promise<UsageRow[]> {
    return this.db.all<UsageRow>("SELECT ts, session, kind, page, target, ref, duration_ms, vw, theme, status "
      + "FROM ui_events WHERE ts >= ? ORDER BY id", ts);
  }
}
