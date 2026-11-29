/** File adapters (port of backend/adapters/): parse() gets the uploaded bytes. */
export interface Txn {
  account_id: number;
  date: string;
  description: string;
  amount: number;
  amount_base: number;
  category: string | null;
  value_date: string | null;
  reference: string | null;
  balance: number | null;
  notes: string | null;
}

export interface Bal {
  account_id: number;
  date: string;
  amount_native: number;
  amount_base: number;
}

export const txn = (t: Partial<Txn> & Pick<Txn, "account_id" | "date" | "description" | "amount" | "amount_base">): Txn => ({
  category: null, value_date: null, reference: null, balance: null, notes: null, ...t,
});

export type GetRate = (currency: string) => Promise<number>;
export type Categorise = (description: string, reference: string) => string;

export interface ParseArgs {
  data: Uint8Array;
  accountId: number;
  accountCurrency: string;
  baseCurrency: string;
  getRate: GetRate;
  categorise?: Categorise;
}

export interface Adapter {
  NAME: string;
  FILE_TYPES: string[];
  IMPORTS: "transactions" | "balances";
  parse(args: ParseArgs): Promise<(Txn | Bal)[]>;
  detect(data: Uint8Array): Promise<boolean>;
}

/** Python's bytes.decode("utf-8-sig"): strict UTF-8, a leading BOM dropped. */
export function decodeUtf8Sig(data: Uint8Array): string {
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(data);
  return text.startsWith("﻿") ? text.slice(1) : text;
}

/** dateutil.parser.parse(value, dayfirst=True) for the shapes bank exports
 * use: ISO dates/datetimes and day-first numeric dates. null otherwise. */
export function parseDayFirst(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const s = String(value).trim();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?$/.exec(s);
  if (m) return ymd(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{2}|\d{4})(?:[T ]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?$/.exec(s);
  if (m) {
    let year = +m[3];
    if (m[3].length === 2) year += year < 69 ? 2000 : 1900;   // close to dateutil's century guess
    const a = +m[1];
    const b = +m[2];
    // dayfirst: day/month, unless that is impossible and month/day is not.
    return ymd(year, b, a) ?? (a <= 12 ? ymd(year, a, b) : null);
  }
  m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (m) return ymd(+m[1], +m[2], +m[3]);
  return null;
}

export function ymd(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1) return null;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (d > last || y < 1) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** datetime.strptime(s, "%Y%m%d") → YYYY-MM-DD, throwing like Python on a mismatch. */
export function strptimeYmd(s: string): string {
  const m = /^(\d{4})(\d{1,2})(\d{1,2})$/.exec(s);
  const out = m && m[0].length === 8 ? ymd(+m[1], +m[2], +m[3]) : null;
  if (!out) throw new Error(`time data '${s}' does not match format '%Y%m%d'`);
  return out;
}
