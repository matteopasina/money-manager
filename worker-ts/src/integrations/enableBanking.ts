/** Live bank sync through Enable Banking (PSD2 AIS, read-only), port of
 * backend/integrations/enable_banking.py. One application (App ID + RS256 key)
 * connects to many banks; each bank keeps its session and account UID under
 * `<bank>_eb_*`. */
import { categorise } from "../categoriser";
import type { Container } from "../context";
import { IntegrationError } from "../errors";
import { type HttpResponse, TransportError } from "../http";
import { pyFloat, pyRound } from "../py";
import { accountOrError, accountSetting, type Integration, intSetting, runSteps, toBase } from "./base";

export const API = "https://api.enablebanking.com";
const RETRY_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const EXPIRED_CODES = new Set(["EXPIRED_SESSION", "CLOSED_SESSION", "SESSION_DOES_NOT_EXIST"]);
const UNREACHABLE = "Enable Banking is temporarily unreachable. Try again shortly.";

export interface Bank {
  id: string;
  name: string;
  country: string;
  search: string;
  /** BBVA: `<bank>_eb_tx_date_from` stops a sync re-fetching the Excel-covered period. */
  txDateFloor: boolean;
}

export const REVOLUT: Bank = { id: "revolut", name: "Revolut", country: "LT", search: "revolut", txDateFloor: false };
export const BBVA: Bank = { id: "bbva", name: "BBVA", country: "IT", search: "bbva", txDateFloor: true };

type Json = Record<string, any>;

function apiError(r: HttpResponse): IntegrationError {
  let payload: unknown;
  try {
    payload = r.json();
  } catch {
    payload = {};
  }
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) payload = {};
  const p = payload as Json;
  const code = p.error || null;
  const msg = p.message || "The banking service could not complete the request";
  return new IntegrationError(502, `Enable Banking ${r.status_code}: ${msg}${code ? ` (${code})` : ""}`, code ?? undefined);
}

const sha256 = async (s: string) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** One per isolate: the signed token is reused across requests. */
let tokenCache: [fingerprint: string, jwt: string, exp: number] | null = null;
export const resetTokenCache = () => {
  tokenCache = null;
};

export class EnableBankingClient {
  constructor(private readonly c: Container) {}

  /** A short-lived RS256 JWT, reused until 5 minutes before it expires. */
  async headers(): Promise<Record<string, string>> {
    const appId = (await this.c.settings.get("enablebanking_application_id", "")).trim();
    const key = (await this.c.settings.get("enablebanking_private_key", "")).trim();
    if (!appId || !key) throw new IntegrationError(400, "Set Enable Banking Application ID and Private Key first");
    const now = Math.floor(this.c.clock.now().getTime() / 1000);
    const fingerprint = await sha256(`${appId}\n${key}`);
    if (tokenCache && tokenCache[0] === fingerprint && now < tokenCache[2] - 300) {
      return { Authorization: `Bearer ${tokenCache[1]}`, "Content-Type": "application/json" };
    }
    let token: string;
    try {
      token = await this.c.rs256({ iss: "enablebanking.com", aud: "api.enablebanking.com", iat: now, exp: now + 3600 }, key, appId);
    } catch (err) {
      throw new IntegrationError(400, `Could not sign Enable Banking JWT — check the private key format: ${(err as Error).message}`);
    }
    tokenCache = [fingerprint, token, now + 3600];
    return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  }

  /** Reads are retried; authorisation code exchanges (post) are single-use. */
  async get(path: string, params?: Record<string, string>): Promise<Json> {
    let r: HttpResponse | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        r = await this.c.http.get(`${API}${path}`, { headers: await this.headers(), params, timeout: 15 });
        if (!RETRY_STATUSES.has(r.status_code) || attempt === 2) break;
      } catch (err) {
        if (!(err instanceof TransportError)) throw err;
        if (attempt === 2) throw new IntegrationError(503, UNREACHABLE);
      }
      await this.c.sleep(0.5 * (attempt + 1));
    }
    if (!r!.is_success) throw apiError(r!);
    return r!.json() as Json;
  }

  async post(path: string, body: Json): Promise<Json> {
    let r: HttpResponse;
    try {
      r = await this.c.http.post(`${API}${path}`, { headers: await this.headers(), json: body, timeout: 15 });
    } catch (err) {
      if (err instanceof TransportError) throw new IntegrationError(503, UNREACHABLE);
      throw err;
    }
    if (!r.is_success) throw apiError(r);
    return r.json() as Json;
  }

  /** The whole inclusive date range, fetched before anything is imported. */
  async transactions(uid: string, dateFrom: string, dateTo: string): Promise<Json[]> {
    const params: Record<string, string> = { date_from: dateFrom, date_to: dateTo };
    const rows: Json[] = [];
    const seen = new Set<string>();
    for (;;) {
      const data = await this.get(`/accounts/${uid}/transactions`, { ...params });
      rows.push(...(data.transactions ?? []));
      const key = data.continuation_key;
      if (!key) return rows;
      if (seen.has(key)) throw new IntegrationError(502, "Enable Banking repeated a transactions page. Please retry the sync.");
      seen.add(key);
      params.continuation_key = key;
    }
  }
}

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export class EnableBankingIntegration implements Integration {
  readonly id: string;
  readonly name: string;

  constructor(readonly bank: Bank, private readonly c: Container, private readonly client: EnableBankingClient) {
    this.id = bank.id;
    this.name = bank.name;
  }

  private async setting(name: string): Promise<string> {
    return (await this.c.settings.get(`${this.bank.id}_eb_${name}`, "")).trim();
  }

  async aspsps(country: string, search: string) {
    const data = await this.client.get("/aspsps", { country: country.toUpperCase() });
    return ((data.aspsps ?? []) as Json[])
      .filter((a) => String(a.name ?? "").toLowerCase().includes(search.toLowerCase()))
      .map((a) => ({ name: a.name, country: a.country }));
  }

  async connect(redirectUri: string) {
    const name = await this.setting("aspsp_name");
    const country = await this.setting("aspsp_country");
    if (!name || !country) throw new IntegrationError(400, `Look up and save the ${this.bank.name} institution first`);
    const validUntil = `${new Date(this.c.clock.now().getTime() + 180 * 86400_000).toISOString().slice(0, 19)}.000Z`;
    const data = await this.client.post("/auth", {
      aspsp: { name, country }, access: { valid_until: validUntil },
      state: this.bank.id, redirect_url: redirectUri, psu_type: "personal",
    });
    return { url: data.url };
  }

  async exchangeCode(code: string) {
    const data = await this.client.post("/sessions", { code });
    const accounts = (data.accounts ?? []) as Json[];
    await this.c.settings.set(`${this.bank.id}_eb_session_id`, data.session_id);
    if (accounts.length) await this.c.settings.set(`${this.bank.id}_eb_account_uid`, accounts[0].uid);
    return {
      session_id: data.session_id,
      accounts: accounts.map((a) => ({ uid: a.uid, name: a.name ?? "", currency: a.currency ?? "" })),
    };
  }

  async linkStatus() {
    const sessionId = await this.setting("session_id");
    if (!sessionId) return { status: "not_connected" };
    let data: Json;
    try {
      data = await this.client.get(`/sessions/${sessionId}`);
    } catch (err) {
      if (!(err instanceof IntegrationError)) throw err;
      // Credentials, rate limits and outages do not prove consent has expired.
      return { status: err.code && EXPIRED_CODES.has(err.code) ? "expired" : "unknown", message: err.message };
    }
    const status = data.status;
    if (status !== "AUTHORIZED") return { status: ["EXPIRED", "CLOSED", "REVOKED"].includes(status) ? "expired" : "unknown" };
    return {
      status: "active", valid_until: data.access?.valid_until ?? null,
      account_uid: await this.setting("account_uid"), account_count: (data.accounts ?? []).length,
    };
  }

  private async linkedUid(): Promise<string> {
    const uid = await this.setting("account_uid");
    if (!uid) throw new IntegrationError(400, `${this.bank.name} not linked — connect first in Connections`);
    return uid;
  }

  async syncTransactions(accountId: number, days = 90) {
    const account = await accountOrError(this.c, accountId);
    const uid = await this.linkedUid();
    // Both ends are inclusive: 90 days means today plus 89 earlier days.
    const now = this.c.clock.now().getTime();
    const today = isoDay(now);
    let dateFrom = isoDay(now - (days - 1) * 86400_000);
    if (this.bank.txDateFloor) {
      const floor = await this.setting("tx_date_from");
      if (floor && floor > dateFrom) dateFrom = floor;
      if (dateFrom > today) throw new IntegrationError(400, "The configured transaction start date is in the future");
    }
    const fetched = await this.client.transactions(uid, dateFrom, today);
    const rules = await this.c.categories.rules();
    const rows = [];
    for (const t of fetched) {
      try {
        const amt = (t.transaction_amount ?? {}) as Json;
        let amount = toFloat(amt.amount ?? 0);
        if (amount === 0) continue;
        if (t.credit_debit_indicator === "DBIT") amount = -amount;
        const currency = String(amt.currency || account.currency).toUpperCase();
        const desc = ((t.remittance_information || []) as string[]).join(" ").trim() || `${this.bank.name} transaction`;
        const ref = t.entry_reference || t.transaction_id || "";
        rows.push({
          account_id: accountId, date: t.booking_date || String(t.transaction_date || "").slice(0, 10),
          value_date: t.value_date ?? null, description: desc, reference: ref, amount,
          amount_base: pyRound(await toBase(this.c, amount, currency), 4),
          category: categorise(desc, ref, rules), balance: null, notes: null,
        });
      } catch (err) {
        console.warn(`${this.bank.name}: skipping transaction: ${(err as Error).message}`);
      }
    }
    const [inserted, skipped] = await this.c.transactions.insert(rows);
    return { inserted, skipped };
  }

  async syncBalances(accountId: number) {
    const account = await accountOrError(this.c, accountId);
    const uid = await this.linkedUid();
    const balances = ((await this.client.get(`/accounts/${uid}/balances`)).balances ?? []) as Json[];
    if (!balances.length) throw new IntegrationError(502, "No balance returned by Enable Banking");
    const bal = balances.find((b) => b.balance_type === "CLBD") ?? balances[0];
    const amount = toFloat(bal.balance_amount.amount);
    const currency = String(bal.balance_amount.currency || account.currency).toUpperCase();
    const today = isoDay(this.c.clock.now().getTime());
    const inserted = await this.c.balances.upsert([[accountId, today, amount, pyRound(await toBase(this.c, amount, currency), 4)]]);
    return { inserted, skipped: 0 };
  }

  async isConfigured(): Promise<boolean> {
    return Boolean((await this.c.settings.get("enablebanking_application_id", "")).trim()
      && (await this.c.settings.get("enablebanking_private_key", "")).trim()
      && (await this.setting("account_uid"))
      && (await intSetting(this.c, `${this.bank.id}_account_id`)) !== null);
  }

  async sync(): Promise<string> {
    const accountId = await accountSetting(this.c, `${this.bank.id}_account_id`);
    return runSteps([["Transactions", () => this.syncTransactions(accountId, 90)], ["Balance", () => this.syncBalances(accountId)]]);
  }
}

/** float(value) for JSON values: numbers as is, strings through Python's parser. */
export function toFloat(v: unknown): number {
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "string") return pyFloat(v);
  throw new TypeError(`float() argument must be a string or a real number, not '${v === null ? "NoneType" : typeof v}'`);
}
