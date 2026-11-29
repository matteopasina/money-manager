/** Automatic account sync (port of backend/services/sync.py). Each integration
 * syncs only when due: now - last success >= auto_sync_interval_hours. One
 * failing integration never blocks the others. */
import { parseIso } from "../clock";
import type { Container } from "../context";
import { NotFound } from "../errors";
import type { Integration } from "../integrations/base";
import { message } from "../integrations/base";
import { pyFloat } from "../py";

export interface SyncResult {
  id: string;
  name: string;
  result: "not_configured" | "up_to_date" | "success" | "error";
  message?: string;
}

export class SyncService {
  constructor(private readonly c: Container, readonly integrations: Integration[]) {}

  async enabled(): Promise<boolean> {
    return (await this.c.settings.get("auto_sync_enabled", "true")) === "true";
  }

  /** Interval in ms (at least an hour; unreadable settings mean 24 h). */
  async intervalMs(): Promise<number> {
    let hours: number;
    try {
      hours = pyFloat(await this.c.settings.get("auto_sync_interval_hours", "24"));
    } catch {
      hours = 24;
    }
    return Math.max(hours, 1) * 3600_000;
  }

  async isDue(id: string): Promise<boolean> {
    const last = await this.c.syncLog.last(id, "success");
    if (!last) return true;
    return this.c.clock.now().getTime() - parseIso(last.ran_at).getTime() >= (await this.intervalMs());
  }

  record(id: string, status: string, msg: string): Promise<void> {
    return this.c.syncLog.record(id, status, msg, this.c.clock.nowIso());
  }

  /** Sync every configured integration that is due (or all, when forced).
   * `only` syncs one; `limit` stops after that many actual syncs (the cron does one per run). */
  async runAll(force = false, opts: { only?: string | null; limit?: number | null } = {}): Promise<SyncResult[]> {
    const { only = null, limit = null } = opts;
    const enabled = await this.enabled();
    if (only !== null && !this.integrations.some((i) => i.id === only)) throw new NotFound(`Unknown integration: ${only}`);
    const results: SyncResult[] = [];
    let ran = 0;
    for (const integration of this.integrations) {
      const { id, name } = integration;
      if (only !== null && id !== only) continue;
      if (limit !== null && ran >= limit) break;
      if (!(await integration.isConfigured())) {
        results.push({ id, name, result: "not_configured" });
        continue;
      }
      if (!force && (!enabled || !(await this.isDue(id)))) {
        results.push({ id, name, result: "up_to_date" });
        continue;
      }
      ran++;
      try {
        const msg = await integration.sync();
        await this.record(id, "success", msg);
        results.push({ id, name, result: "success", message: msg });
      } catch (err) {
        const msg = message(err).slice(0, 300);
        await this.record(id, "error", msg);
        results.push({ id, name, result: "error", message: msg });
        console.warn(`Auto-sync ${id} failed: ${msg}`);
      }
    }
    return results;
  }

  async status() {
    const integrations = [];
    for (const integration of this.integrations) {
      const last = await this.c.syncLog.last(integration.id);
      const lastSuccess = await this.c.syncLog.last(integration.id, "success");
      const configured = await integration.isConfigured();
      integrations.push({
        id: integration.id, name: integration.name, configured,
        last_status: last?.status ?? null, last_message: last?.message ?? null, last_run_at: last?.ran_at ?? null,
        last_success_at: lastSuccess?.ran_at ?? null,
        due: configured && (await this.isDue(integration.id)),
      });
    }
    return {
      enabled: await this.enabled(),
      interval_hours: pyFloat(await this.c.settings.get("auto_sync_interval_hours", "24")),
      integrations,
    };
  }
}
