/** File adapters: Amex CSV and BBVA xlsx edge cases (invented statements only). */
import { describe, expect, it } from "vitest";
import { AmericanExpressAdapter as Amex } from "../src/adapters/americanExpress";
import type { Txn } from "../src/adapters/base";
import { BBVAAdapter } from "../src/adapters/bbva";
import { categorise } from "../src/categoriser";
import { emptyWorld, type World } from "./demo";
import { xlsx } from "./xlsx";

const statement = (rows: string) => new TextEncoder().encode(`﻿Data,Descrizione,Importo\n${rows}`);
const parse = (data: Uint8Array, currency = "EUR", rate = 1, cat?: (d: string, r: string) => string) =>
  Amex.parse({ data, accountId: 42, accountCurrency: currency, baseCurrency: "CZK", getRate: async () => rate, categorise: cat }) as Promise<Txn[]>;

async function upload(w: World, url: string, adapter: string, accountId: number, filename: string, data: Uint8Array) {
  const form = new FormData();
  form.append("adapter_name", adapter);
  form.append("account_id", String(accountId));
  form.append("file", new File([data], filename));
  return (await w.request("POST", url, { form })).json() as Promise<any>;
}

describe("American Express", () => {
  it("reads dates, signs, fees, refunds and categories", async () => {
    const data = statement('03/04/2025,Example hotel,"123,45"\n03/05/2025,Example refund,"-10,00"\n03/06/2025,ADDEBITO IN C/C SALVO BUON FINE,"-200,00"\n'
      + '03/07/2025,IMPOSTA DI BOLLO,"2,00"\n03/07/2025,QUOTA ASSOCIATIVA MENSILE ESENTE DA IVA,"12,00"\n');
    const rows = await parse(data, "EUR", 25, (d) => (d.includes("hotel") ? "Travel" : "Other"));
    expect(await Amex.detect(data)).toBe(true);
    expect(rows[0].date).toBe("2025-03-04");   // month first, even for ambiguous dates
    expect([rows[0].amount, rows[0].amount_base, rows[0].category]).toEqual([-123.45, -3086.25, "Travel"]);
    expect([rows[1].amount, rows[2].amount, rows[2].category]).toEqual([10, 200, "Transfer"]);
    expect(rows.slice(3).map((r) => r.category)).toEqual(["Bills", "Bills"]);
  });

  for (const row of ['13/01/2025,Example,"10,00"', '03/01/2025,Example,"NaN"', "03/01/2025,Example,invalid", '03/01/2025,,"10,00"',
    "03/01/2025,Example,10.00", "03/01/2025,Example", '03/01/2025,ADDEBITO IN C/C SALVO BUON FINE,"10,00"']) {
    it(`rejects ${row} without echoing private text`, async () => {
      const err = await parse(statement(`03/01/2025,Private merchant,"5,00"\n${row}`)).catch((e: Error) => e);
      expect(String(err)).toMatch(/CSV line 3/);
      expect(String(err)).not.toMatch(/Private merchant/);
    });
  }

  it("needs the right header and an EUR account", async () => {
    await expect(parse(statement(""), "USD")).rejects.toThrow(/EUR/);
    const other = new TextEncoder().encode("Date,Description,Amount\n");
    expect(await Amex.detect(other)).toBe(false);
    await expect(parse(other)).rejects.toThrow(/columns/);
  });

  it("imports through the API idempotently", async () => {
    const w = await emptyWorld();
    const c = await w.container();
    const account = await c.accounts.add("Synthetic card", "EUR", "credit_card");
    const data = statement('03/04/2025,Example shop,"25,00"\n');
    expect((await upload(w, "/api/import/preview", Amex.NAME, account.id, "synthetic.csv", data)).preview[0].amount).toBe(-25);
    expect((await c.transactions.rows({ limit: 1 })).length).toBe(0);
    expect(await upload(w, "/api/import/confirm", Amex.NAME, account.id, "synthetic.csv", data)).toEqual({ inserted: 1, skipped: 0 });
    expect(await upload(w, "/api/import/confirm", Amex.NAME, account.id, "synthetic.csv", data)).toEqual({ inserted: 0, skipped: 1 });
  });

  it("keeps the extended details and tells same-amount purchases apart", async () => {
    const w = await emptyWorld();
    const c = await w.container();
    const account = await c.accounts.add("Synthetic card", "EUR", "credit_card");
    const header = "Data,Descrizione,Importo,Dettagli completi,Compare sul tuo estratto conto come,Indirizzo,Città/Stato,CAP,Paese,Riferimento,Categoria";
    const line = (ref: string) => `03/04/2025,Example shop,"25,00",Synthetic details,Example shop,Example street,Example city,00000,IT,${ref},Miscellaneous-Other`;
    const data = new TextEncoder().encode(`﻿${header}\r\n${line("SYNTHETIC-001")}\r\n${line("SYNTHETIC-002")}\r\n`);
    expect(await Amex.detect(data)).toBe(true);
    const rows = await parse(data);
    expect(new Set(rows.map((r) => r.description)).size).toBe(2);
    expect(rows[0].reference).toBe("SYNTHETIC-001");
    expect(JSON.parse(rows[0].notes!)["Dettagli completi"]).toBe("Synthetic details");
    expect(await upload(w, "/api/import/confirm", Amex.NAME, account.id, "extended.csv", data)).toEqual({ inserted: 2, skipped: 0 });
    expect(await upload(w, "/api/import/confirm", Amex.NAME, account.id, "extended.csv", data)).toEqual({ inserted: 0, skipped: 2 });
  });
});

const bbvaFile = (rows: { date: string; desc: string; amount: number }[]) => xlsx([
  ["BBVA", "", "", "", ""], ["Data", "Data valuta", "Parola chiave", "Movimento", "Importo", "Disponibile"],
  ...rows.map((r) => [r.date, "", r.desc, "", r.amount, ""])]);
const bbva = (data: Uint8Array, cat?: (d: string, r: string) => string) =>
  BBVAAdapter.parse({ data, accountId: 1, accountCurrency: "EUR", baseCurrency: "EUR", getRate: async () => 1, categorise: cat }) as Promise<Txn[]>;

describe("BBVA", () => {
  it("parses transactions and day-first dates", async () => {
    const txns = await bbva(bbvaFile([{ date: "01/01/2024", desc: "Amazon", amount: -50 }, { date: "15/03/2024", desc: "Salary", amount: 2000 }]));
    expect(txns.map((t) => [t.description, t.amount, t.date])).toEqual([["Amazon", -50, "2024-01-01"], ["Salary", 2000, "2024-03-15"]]);
  });

  it("skips a row with a bad date", async () => {
    const txns = await bbva(bbvaFile([{ date: "INVALID_DATE", desc: "Bad", amount: -10 }, { date: "01/01/2024", desc: "Good", amount: -20 }]));
    expect(txns.map((t) => t.description)).toEqual(["Good"]);
  });

  it("detects its own files only", async () => {
    expect(await BBVAAdapter.detect(bbvaFile([{ date: "01/01/2024", desc: "Test", amount: -10 }]))).toBe(true);
    expect(await BBVAAdapter.detect(xlsx([["Hello", "World"]]))).toBe(false);
  });

  it("applies the categoriser", async () => {
    const rules = [{ id: 1, keyword: "supermercado", category_name: "Groceries", match_field: "description", priority: 10 }];
    const txns = await bbva(bbvaFile([{ date: "01/01/2024", desc: "Supermercado", amount: -30 }]), (d, r) => categorise(d, r, rules));
    expect(txns[0].category).toBe("Groceries");
  });
});
