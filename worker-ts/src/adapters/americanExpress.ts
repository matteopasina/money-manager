/** Italian Amex CSV: US-style dates, decimal commas, positive card charges (port of backend/adapters/american_express.py). */
import { pyDumps, pyRound } from "../py";
import { type Adapter, decodeUtf8Sig, type Txn, txn, ymd } from "./base";
import { readCsv } from "./csv";

const HEADER = ["Data", "Descrizione", "Importo"];
const EXTRA = ["Dettagli completi", "Compare sul tuo estratto conto come", "Indirizzo", "Città/Stato", "CAP", "Paese", "Riferimento", "Categoria"];
const same = (a: string[] | undefined, b: string[]) => !!a && a.length === b.length && a.every((x, i) => x === b[i]);
const isHeader = (h: string[] | undefined) => same(h, HEADER) || same(h, [...HEADER, ...EXTRA]);

export const AmericanExpressAdapter: Adapter = {
  NAME: "American Express (Italy)",
  FILE_TYPES: ["csv"],
  IMPORTS: "transactions",
  async parse({ data, accountId, accountCurrency, getRate, categorise }) {
    if (accountCurrency !== "EUR") throw new Error("American Express Italy CSV requires an EUR account");
    const rate = await getRate(accountCurrency);
    const rows = readCsv(decodeUtf8Sig(data));
    const header = rows[0];
    if (!isHeader(header)) throw new Error("Expected Amex CSV columns: Data,Descrizione,Importo");
    const records: Txn[] = [];
    rows.slice(1).forEach((row, i) => {
      const line = i + 2;
      if (!row.length || row.every((v) => !v.trim())) return;
      let date: string | null;
      let description: string;
      let amount: number;
      try {
        if (row.length !== header.length) throw new Error();
        const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(row[0].trim());
        date = m ? ymd(+m[3], +m[1], +m[2]) : null;
        if (!date) throw new Error();
        description = row[1].trim();
        const raw = row[2].trim();
        if (!/^[+-]?(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{2})?$/.test(raw)) throw new Error();
        amount = -Number(raw.replace(/\./g, "").replace(",", "."));
        if (!description || !Number.isFinite(amount)) throw new Error();
      } catch {
        // Do not echo private statement contents in errors or logs.
        throw new Error(`Invalid Amex transaction at CSV line ${line}`);
      }
      const normalised = description.toUpperCase().split(/\s+/).filter(Boolean).join(" ");
      const extras: Record<string, string> = {};
      header.slice(3).forEach((h, k) => {
        if (k + 3 < row.length) extras[h] = row[k + 3];
      });
      const reference = (extras["Riferimento"] ?? "").trim() || null;
      let category: string | null;
      if (normalised === "ADDEBITO IN C/C SALVO BUON FINE") {
        if (amount <= 0) throw new Error(`Unexpected Amex payment sign at CSV line ${line}`);
        category = "Transfer";
      } else if (normalised === "IMPOSTA DI BOLLO" || normalised === "QUOTA ASSOCIATIVA MENSILE ESENTE DA IVA") category = "Bills";
      else category = categorise ? categorise(description, reference ?? "") : null;
      records.push(txn({ account_id: accountId, date, description, amount, amount_base: pyRound(amount * rate, 4), category, reference,
        notes: Object.keys(extras).length ? pyDumps(extras, new Set(), false, false) : null }));
    });
    // The database deduplicates by date/description/amount; distinct Amex references identify genuine repeats.
    const key = (r: Txn) => JSON.stringify([r.date, r.description, r.amount]);
    const counts = new Map<string, number>();
    for (const r of records) counts.set(key(r), (counts.get(key(r)) ?? 0) + 1);
    for (const r of records) {
      if ((counts.get(key(r)) ?? 0) > 1) {
        if (!r.reference) throw new Error("Repeated Amex transactions require the CSV with extra details");
        r.description += ` [Amex: ${r.reference}]`;
      }
    }
    return records;
  },
  async detect(data) {
    try {
      return isHeader(readCsv(decodeUtf8Sig(data))[0]);
    } catch {
      return false;
    }
  },
};
