/** Interactive Brokers through the Flex Web Service (port of
 * backend/integrations/ib_flex.py). The token travels in the URL: never log it. */
import { IBBalancesAdapter, IBTransactionsAdapter } from "../adapters/interactiveBrokers";
import type { Txn } from "../adapters/base";
import { categorise } from "../categoriser";
import type { Container } from "../context";
import { IntegrationError } from "../errors";
import { HttpStatusError, TransportError } from "../http";
import { findtext, parseXml, type XmlElement } from "../xml";
import { accountOrError, accountSetting, type Integration, intSetting, runSteps } from "./base";

export const SEND_URL = "https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/SendRequest";
const RETRY_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

function flexError(root: XmlElement): never {
  const code = findtext(root, "ErrorCode") || "unknown";
  const msg = findtext(root, "ErrorMessage") || "Unexpected IB response";
  if (code === "1012" || code === "1015") {
    throw new IntegrationError(400, `IB token is expired or invalid (${code}). Replace the Flex Web Service token in Connections.`);
  }
  throw new IntegrationError(["1001", "1009", "1021"].includes(code) ? 503 : 400, `IB API (${code}): ${msg}`);
}

export class IBFlexIntegration implements Integration {
  readonly id = "ib";
  readonly name = "Interactive Brokers";

  constructor(private readonly c: Container) {}

  /** Retry transient reads, keeping the same report reference when polling. */
  private async read(url: string): Promise<string> {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return new TextDecoder().decode(await this.c.http.read(url, { timeout: 30 }));
      } catch (err) {
        if (err instanceof HttpStatusError) {
          if (!RETRY_STATUSES.has(err.status)) throw new IntegrationError(502, `IB API returned HTTP ${err.status}`);
        } else if (!(err instanceof TransportError)) throw err;
      }
      if (attempt < 2) await this.c.sleep(2 * (attempt + 1));
    }
    throw new IntegrationError(502, "IB API is temporarily unreachable or timed out after 3 attempts. Please retry shortly.");
  }

  /** Report generation can fail transiently even with a valid token. */
  async fetchStatement(token: string, queryId: string): Promise<string> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.fetchOnce(token, queryId);
      } catch (err) {
        if (!(err instanceof IntegrationError) || err.status !== 503 || attempt === 2) throw err;
        await this.c.sleep(2 * (attempt + 1));
      }
    }
  }

  private async fetchOnce(token: string, queryId: string): Promise<string> {
    let root = parseXml(await this.read(`${SEND_URL}?t=${token}&q=${queryId}&v=3`));
    if (findtext(root, "Status") !== "Success") flexError(root);
    const ref = findtext(root, "ReferenceCode");
    let base = findtext(root, "Url") || findtext(root, "url");
    if (!ref || !base) throw new IntegrationError(502, "IB API returned an unexpected response format");
    // Older responses can still advertise the legacy servlet endpoint.
    base = base.replace("/Universal/servlet/FlexStatementService.GetStatement", "/AccountManagement/FlexWebService/GetStatement");
    const pollUrl = `${base}?q=${ref}&t=${token}&v=3`;
    for (let attempt = 0; attempt < 12; attempt++) {   // IB typically takes 1-5 seconds
      await this.c.sleep(attempt === 0 ? 1 : 2);
      const body = await this.read(pollUrl);
      root = parseXml(body);
      if (root.tag === "FlexQueryResponse") return body;
      if (findtext(root, "ErrorCode") === "1019") continue;   // "Statement generation in progress"
      flexError(root);
    }
    throw new IntegrationError(504, "IB statement generation timed out after 25 seconds");
  }

  private async statement(querySetting: string, missing: string): Promise<Uint8Array> {
    const token = (await this.c.settings.get("ib_token", "")).trim();
    const queryId = (await this.c.settings.get(querySetting, "")).trim();
    if (!token || !queryId) throw new IntegrationError(400, missing);
    return new TextEncoder().encode(await this.fetchStatement(token, queryId));
  }

  async syncTransactions(accountId: number) {
    const data = await this.statement("ib_transactions_query_id", "Set IB token and transactions query ID in Settings first");
    const account = await accountOrError(this.c, accountId);
    const rules = await this.c.categories.rules();
    const txns = await IBTransactionsAdapter.parse({ data, accountId, accountCurrency: account.currency,
      baseCurrency: await this.c.settings.baseCurrency(), getRate: (cur) => this.c.fx.rate(cur),
      categorise: (d, r) => categorise(d, r, rules) }) as Txn[];
    const [inserted, skipped] = await this.c.transactions.insert(txns);
    return { inserted, skipped };
  }

  async syncNav(accountId: number) {
    const data = await this.statement("ib_nav_query_id", "Set IB token and NAV query ID in Settings first");
    const account = await accountOrError(this.c, accountId);
    const balances = await IBBalancesAdapter.parse({ data, accountId, accountCurrency: account.currency,
      baseCurrency: await this.c.settings.baseCurrency(), getRate: (cur) => this.c.fx.rate(cur) });
    const inserted = await this.c.balances.upsert(balances.map((b) => {
      const x = b as { account_id: number; date: string; amount_native: number; amount_base: number };
      return [x.account_id, x.date, x.amount_native, x.amount_base];
    }));
    return { inserted, skipped: 0 };
  }

  async isConfigured(): Promise<boolean> {
    return Boolean((await this.c.settings.get("ib_token", "")).trim()
      && (await this.c.settings.get("ib_transactions_query_id", "")).trim()
      && (await this.c.settings.get("ib_nav_query_id", "")).trim()
      && (await intSetting(this.c, "ib_account_id")));
  }

  async sync(): Promise<string> {
    const accountId = await accountSetting(this.c, "ib_account_id");
    return runSteps([["Transactions", () => this.syncTransactions(accountId)], ["NAV", () => this.syncNav(accountId)]]);
  }
}
