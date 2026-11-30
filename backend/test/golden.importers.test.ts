/** test_golden_importers: every file adapter through /api/import (preview,
 * confirm, and a re-import that inserts nothing), errors and detection. */
import { describe, expect, it } from "vitest";
import { registry } from "../src/adapters/registry";
import { demoWorld, importFile, type World } from "./demo";
import { expectSnapshot } from "./snapshots";

const ADAPTERS = ["American Express (Italy)", "BBVA (Spain)", "Binance (Portfolio)", "Binance (Transactions)",
  "Interactive Brokers (NAV)", "Interactive Brokers (Transactions)", "Wide-format Snapshot CSV"];
const ACCOUNT: Record<string, number> = { "Binance (Transactions)": 5, "Binance (Portfolio)": 5, "Interactive Brokers (Transactions)": 4,
  "Interactive Brokers (NAV)": 4, "Wide-format Snapshot CSV": 2 };

const maxIds = async (w: World) => [(await w.sql<{ m: number }>("SELECT MAX(id) m FROM transactions"))[0].m,
  (await w.sql<{ m: number }>("SELECT MAX(id) m FROM balances"))[0].m];

const newRows = async (w: World, tx: number, bal: number) => ({
  transactions: await w.sql("SELECT account_id, date, value_date, description, reference, amount, amount_base, balance, notes, category "
    + "FROM transactions WHERE id > ? ORDER BY id", tx),
  balances: await w.sql("SELECT account_id, date, amount_native, amount_base FROM balances WHERE id > ? ORDER BY id", bal),
});

function form(fields: Record<string, string>, file: { filename: string; data: Uint8Array }) {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.append(k, v);
  f.append("file", new File([file.data], file.filename));
  return f;
}

async function post(w: World, url: string, fields: Record<string, string>, file: { filename: string; data: Uint8Array }) {
  const r = await w.request("POST", url, { form: form(fields, file) });
  const ctype = r.headers.get("content-type") ?? "";
  return { status: r.status, body: ctype.startsWith("application/json") ? await r.json() : await r.text() };
}

const snapName = (adapter: string) => adapter.toLowerCase().replace(/ /g, "_").replace(/[()]/g, "");

describe("importers", () => {
  for (const adapter of ADAPTERS) {
    it(adapter, async () => {
      const w = await demoWorld();
      const [tx, bal] = await maxIds(w);
      const file = importFile(adapter);
      const fields = { adapter_name: adapter, account_id: String(ACCOUNT[adapter] ?? 3) };
      const steps: Record<string, unknown> = {};
      let written;
      for (const step of ["preview", "confirm", "reimport"]) {
        steps[step] = await post(w, step === "preview" ? "/api/import/preview" : "/api/import/confirm", fields, file);
        if (step === "confirm") written = await newRows(w, tx, bal);
      }
      steps.written = written;
      expect(await newRows(w, tx, bal)).toEqual(written);   // re-import changes nothing
      expectSnapshot("importers", snapName(adapter), steps);
    });
  }

  it("errors", async () => {
    const w = await demoWorld();
    const tiny = { filename: "x.csv", data: new TextEncoder().encode("a") };
    const cases: Record<string, [Record<string, string>, { filename: string; data: Uint8Array }]> = {
      unknown_adapter: [{ adapter_name: "Nope", account_id: "1" }, tiny],
      unknown_account: [{ adapter_name: "BBVA (Spain)", account_id: "999" }, { ...tiny, filename: "x.xlsx" }],
      missing_fields: [{ adapter_name: "BBVA (Spain)" }, { ...tiny, filename: "x.xlsx" }],
      amex_non_eur_account: [{ adapter_name: "American Express (Italy)", account_id: "5" }, importFile("American Express (Italy)")],
      bbva_without_header: [{ adapter_name: "BBVA (Spain)", account_id: "1" }, importFile("_bbva_without_header")],
    };
    const out: Record<string, unknown> = {};
    for (const [name, [fields, file]] of Object.entries(cases)) out[name] = await post(w, "/api/import/preview", fields, file);
    expectSnapshot("importers", "errors", out);
  });

  it("detection", async () => {
    const files: Record<string, Uint8Array> = {};
    for (const name of ADAPTERS) {
      const f = importFile(name);
      files[f.filename] = f.data;
    }
    files["garbage.bin"] = new TextEncoder().encode("\x00\x01not a file");
    const result: Record<string, Record<string, boolean>> = {};
    for (const [name, adapter] of [...registry(() => "2026-11-15")].sort(([a], [b]) => (a < b ? -1 : 1))) {
      result[name] = {};
      for (const [f, data] of Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1))) result[name][f] = await adapter.detect(data);
    }
    expectSnapshot("importers", "detection", result);
  });
});
