/** BBVA (Spain) XLSX export with an Italian header row (port of backend/adapters/bbva.py). */
import { pyRound, pyStr } from "../py";
import { type Adapter, parseDayFirst, type Txn, txn } from "./base";
import { type CellValue, sheetRows } from "./xlsx";

const HEADER_KEYWORDS = new Set(["data", "movimento", "importo", "disponibile", "parola chiave", "osservazioni"]);

const str = (v: CellValue): string => (v instanceof Date ? pyDateTime(v) : pyStr(v));
const pyDateTime = (d: Date) => d.toISOString().replace("T", " ").slice(0, 19);
const cells = (row: CellValue[]): Set<string> => new Set(row.filter((v) => v !== null).map((v) => str(v).trim().toLowerCase()));
const overlap = (s: Set<string>) => [...s].filter((x) => HEADER_KEYWORDS.has(x)).length;

/** A numeric cell or numeric text; null otherwise. */
function number(value: CellValue): number | null {
  if (value === null || typeof value === "boolean" || value instanceof Date) return null;
  if (typeof value === "number") return Number.isNaN(value) ? null : value;
  const s = value.trim();
  if (!/^[-+]?(\d[\d_]*\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s) && !/^[-+]?(inf|infinity)$/i.test(s)) return null;
  const n = /inf/i.test(s) ? (s.startsWith("-") ? -Infinity : Infinity) : Number(s.replace(/_/g, ""));
  return Number.isNaN(n) ? null : n;
}

export const BBVAAdapter: Adapter = {
  NAME: "BBVA (Spain)",
  FILE_TYPES: ["xlsx", "xls"],
  IMPORTS: "transactions",
  async parse({ data, accountId, accountCurrency, getRate, categorise }) {
    const rows = await sheetRows(data);
    const header = rows.findIndex((r) => overlap(cells(r)) >= 2);
    if (header < 0) throw new Error("Could not find BBVA header row");
    const columns = new Map<string, number>();
    rows[header].forEach((cell, idx) => {
      const c = cell !== null ? str(cell).trim().toLowerCase() : "";
      const field = c.includes("data valuta") ? "value_date" : c === "data" ? "date" : c.includes("parola chiave") ? "description"
        : c.includes("movimento") ? "reference" : c.includes("importo") ? "amount" : c.includes("disponibile") ? "balance"
          : c.includes("osservazioni") ? "notes" : null;
      if (field && !columns.has(field)) columns.set(field, idx);
    });
    const missing = ["date", "description", "amount"].filter((f) => !columns.has(f));
    if (missing.length) throw new Error(`Required columns not found: ${missing.join(", ")}`);
    const get = (row: CellValue[], f: string): CellValue => {
      const i = columns.get(f);
      return i !== undefined && i < row.length ? row[i] : null;
    };
    const rate = await getRate(accountCurrency);
    const out: Txn[] = [];
    for (const row of rows.slice(header + 1)) {
      if (get(row, "date") === null || get(row, "amount") === null) continue;
      const day = parseDayFirst(get(row, "date"));
      if (day === null) continue;
      const amount = number(get(row, "amount"));
      const description = get(row, "description") !== null ? str(get(row, "description")).trim() : "";
      if (amount === null || description === "") continue;
      const refCell = get(row, "reference");
      const ref = (refCell ? str(refCell) : "").trim() || null;
      const valueDate = get(row, "value_date");
      const notes = get(row, "notes");
      out.push(txn({
        account_id: accountId, date: day, description, amount, amount_base: pyRound(amount * rate, 4),
        category: categorise ? categorise(description, ref ?? "") : null,
        value_date: valueDate !== null ? parseDayFirst(valueDate) : null,
        reference: ref, balance: number(get(row, "balance")), notes: (notes || null) as string | null,
      }));
    }
    return out;
  },
  async detect(data) {
    try {
      return (await sheetRows(data, 10)).some((r) => overlap(cells(r)) >= 3);
    } catch {
      return false;
    }
  },
};
