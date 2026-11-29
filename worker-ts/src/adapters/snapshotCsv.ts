/** Wide-format snapshot CSV: row 1 holds dates, one row per account (port of backend/adapters/snapshot_csv.py). */
import { pyFloat } from "../py";
import { type Adapter, type Bal, decodeUtf8Sig, parseDayFirst } from "./base";
import { readCsv } from "./csv";

const SKIP = new Set(["Totale", "Date", "", "Total", "Cambi", "Liquidi", "Stocks", "Crypto"]);

function amount(raw: string | null): number | null {
  if (raw === null) return null;
  let s = raw.trim().replace(/€/g, "").replace(/\$/g, "").replace(/ /g, "");
  if (!s || ["nan", "n/a", "-"].includes(s.toLowerCase())) return null;
  if (s.includes(".") && s.includes(",")) s = s.replace(/\./g, "").replace(/,/g, ".");
  else if (s.includes(",")) s = s.replace(/,/g, ".");
  try {
    return pyFloat(s);
  } catch {
    return null;
  }
}

/** Rows as text, empty cells null, padded to the first row's width; blank
 * lines skipped and longer rows rejected (like pandas.read_csv(header=None)). */
function readRows(data: Uint8Array): (string | null)[][] {
  const rows = readCsv(decodeUtf8Sig(data)).filter((r) => r.length);
  const width = rows.length ? rows[0].length : 0;
  return rows.map((r, n) => {
    if (r.length > width) throw new Error(`Error tokenizing data. Expected ${width} fields in line ${n + 1}, saw ${r.length}`);
    return [...r.map((c) => (c !== "" ? c : null)), ...Array(width - r.length).fill(null)];
  });
}

export const SnapshotCSVAdapter: Adapter = {
  NAME: "Wide-format Snapshot CSV",
  FILE_TYPES: ["csv"],
  IMPORTS: "balances",
  async parse({ data, accountId }) {
    const raw = readRows(data);
    const headers = raw[1].map((x) => (x ?? "").trim());
    const columns: [string, number | null, number][] = [];
    const first = headers.length > 2 ? parseDayFirst(headers[2]) : null;
    if (first) columns.push([first, 1, 2]);
    for (let i = 3; i < headers.length;) {
      const h = headers[i];
      if (!h) {
        i++;
        continue;
      }
      const date = parseDayFirst(h);
      if (i + 1 < headers.length && headers[i + 1] === h) {
        if (date) columns.push([date, i, i + 1]);
        i += 2;
      } else {
        if (date) columns.push([date, null, i]);
        i++;
      }
    }
    const out: Bal[] = [];
    for (const row of raw.slice(2)) {
      if (row[0] === null) continue;
      const name = row[0].trim();
      if (!name || SKIP.has(name)) continue;
      for (const [date, nativeCol, baseCol] of columns) {
        const base = amount(row[baseCol]);
        if (base === null || base === 0) continue;
        const native = nativeCol !== null ? amount(row[nativeCol]) ?? base : base;
        out.push({ account_id: accountId, date, amount_native: native, amount_base: base });
      }
    }
    return out;
  },
  async detect() {
    return false;
  },
};
