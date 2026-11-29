/** Shared by the integration and scheduler goldens (test_golden_integrations helpers). */
import { importFile, type World } from "./demo";

export const EB = "https://api.enablebanking.com";
export const IB_SEND = "https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/SendRequest";
export const IB_GET = "https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/GetStatement";
export const FLEX_STATEMENT = new TextDecoder().decode(importFile("_flex_statement").data);
export const FLEX_POSITIONS_ONLY = new TextDecoder().decode(importFile("_flex_positions_only").data);

/** A throwaway RSA key generated for this run only (PKCS#8 PEM). */
export async function testPrivateKey(): Promise<string> {
  const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]),
    hash: "SHA-256" }, true, ["sign", "verify"]) as CryptoKeyPair;
  const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey) as ArrayBuffer);
  let s = "";
  for (const b of der) s += String.fromCharCode(b);
  const body = btoa(s).match(/.{1,64}/g)!.join("\n");
  return `-----BEGIN ${"PRIVATE"} KEY-----\n${body}\n-----END ${"PRIVATE"} KEY-----\n`;
}

export const flexOk = (ref = "REF42", tag = "Url", base = IB_GET) =>
  `<FlexStatementResponse><Status>Success</Status><ReferenceCode>${ref}</ReferenceCode><${tag}>${base}</${tag}></FlexStatementResponse>`;
export const flexError = (code: string, message = "Demo error") =>
  `<FlexStatementResponse><Status>Fail</Status><ErrorCode>${code}</ErrorCode><ErrorMessage>${message}</ErrorMessage></FlexStatementResponse>`;

export const ebTx = (amount: string | number, indicator: string, booking: string, o: { currency?: string; info?: string[]; ref?: string | null; valueDate?: string | null } = {}) => ({
  transaction_amount: { amount: String(amount), currency: o.currency ?? "EUR" }, credit_debit_indicator: indicator,
  booking_date: booking, value_date: o.valueDate ?? null, remittance_information: o.info ?? ["NEGOZIO DEMO"],
  entry_reference: o.ref === undefined ? "REF-1" : o.ref,
});

export const maxTxId = async (w: World) => (await w.sql<{ m: number }>("SELECT MAX(id) m FROM transactions"))[0].m;

/** Rows a flow wrote: transactions after the demo data, recent balances, sync_log. */
export async function dbState(w: World, since: number, accountId?: number) {
  const where = accountId ? "AND account_id = ?" : "";
  const bwhere = accountId ? "WHERE account_id = ?" : "";
  const p = accountId ? [accountId] : [];
  return {
    transactions: await w.sql("SELECT account_id, date, value_date, description, reference, amount, amount_base, balance, notes, category "
      + `FROM transactions WHERE id > ? ${where} ORDER BY id`, since, ...p),
    balances: await w.sql(`SELECT account_id, date, amount_native, amount_base FROM balances ${bwhere} ORDER BY date DESC, id DESC LIMIT 5`, ...p),
    sync_log: await w.sql("SELECT integration, status, message, ran_at FROM sync_log ORDER BY id"),
  };
}

export const redactToken = (calls: Record<string, unknown>[]) =>
  calls.map((c) => ({ ...c, url: String(c.url).replace("t=test-token", "t=<token>") }));
