/** What every integration offers the scheduler, and shared sync plumbing
 * (port of backend/integrations/base.py). */
import type { Container } from "../context";
import { IntegrationError } from "../errors";
import type { Account } from "../repositories/accounts";

export interface Integration {
  id: string;     // sync_log key, e.g. "bbva"
  name: string;   // shown in Connections
  isConfigured(): Promise<boolean>;
  /** Import what's new; returns the message stored in sync_log. */
  sync(): Promise<string>;
}

export async function accountOrError(c: Container, accountId: number): Promise<Account> {
  const account = await c.accounts.get(accountId);
  if (!account) throw new IntegrationError(400, `Account ${accountId} not found`);
  return account;
}

/** str.isdigit() on the stripped setting, else null. */
export async function intSetting(c: Container, key: string): Promise<number | null> {
  const raw = (await c.settings.get(key, "")).trim();
  return /^\d+$/.test(raw) ? Number(raw) : null;
}

export async function accountSetting(c: Container, key: string): Promise<number> {
  const id = await intSetting(c, key);
  if (id === null) throw new IntegrationError(400, `Set ${key} first`);
  return id;
}

/** str(exception) as Python prints it for the errors the syncs can raise. */
export const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Run every step even if one fails (a transactions failure must not prevent
 * a fresh balance snapshot); fail with all messages if any did. */
export async function runSteps(steps: [string, () => Promise<{ inserted: number }>][]): Promise<string> {
  const messages: string[] = [];
  const failures: string[] = [];
  for (const [label, run] of steps) {
    try {
      messages.push(`${label}: ${(await run()).inserted} imported.`);
    } catch (err) {
      failures.push(`${label}: ${message(err)}`);
    }
  }
  if (failures.length) throw new IntegrationError(502, [...messages, ...failures].join(" "));
  return messages.join(" ");
}

export async function toBase(c: Container, amount: number, currency: string): Promise<number> {
  const base = (await c.settings.baseCurrency()).toUpperCase();
  return currency === base ? amount : amount * (await c.fx.rate(currency));
}
