/** Bank and broker connections: paging, retries, error classes, isolation. */
import { describe, expect, it, vi } from "vitest";
import type { Container } from "../src/context";
import { IntegrationError } from "../src/errors";
import { response, TransportError } from "../src/http";
import { runSteps } from "../src/integrations/base";
import { apiError } from "../src/integrations/enableBanking";
import { flexError } from "../src/integrations/ibFlex";
import { parseXml } from "../src/xml";
import { fresh } from "./helpers";

const bankOf = (c: Container, id: string) => c.banks[id] as any;
const json = (status: number, body?: unknown) => response(status, new TextEncoder().encode(body === undefined ? "" : JSON.stringify(body)));

describe("Enable Banking", () => {
  for (const provider of ["bbva", "revolut"]) {
    it(`${provider}: syncs an inclusive 90 days, every page, idempotently`, async () => {
      const f = await fresh();
      const account = await f.account("Test bank", "EUR", "liquid");
      await f.c.settings.set(`${provider}_eb_account_uid`, "test-uid");
      const calls: Record<string, string>[] = [];
      const bank = bankOf(f.c, provider);
      bank.client.get = async (_path: string, params: Record<string, string>) => {
        calls.push(params);
        const first = !("continuation_key" in params);
        return { transactions: [{ booking_date: f.today, transaction_amount: { amount: "12", currency: "EUR" }, credit_debit_indicator: "DBIT",
          remittance_information: [first ? "First" : "Second"] }], continuation_key: first ? "page-2" : null };
      };
      expect((await bank.syncTransactions(account, 90)).inserted).toBe(2);
      expect(calls[0].date_from).toBe(new Date(f.w.now - 89 * 86400_000).toISOString().slice(0, 10));
      expect(calls[0].date_to).toBe(f.today);
      expect(calls[1]).toEqual({ ...calls[0], continuation_key: "page-2" });
      expect((await bank.syncTransactions(account, 90)).inserted).toBe(0);
    });

    it(`${provider}: a failing later page imports nothing`, async () => {
      const f = await fresh();
      const account = await f.account("Test bank", "EUR", "liquid");
      await f.c.settings.set(`${provider}_eb_account_uid`, "test-uid");
      const bank = bankOf(f.c, provider);
      bank.client.get = vi.fn().mockResolvedValueOnce({ transactions: [{}], continuation_key: "next" }).mockRejectedValueOnce(new IntegrationError(503, "offline"));
      const insert = vi.spyOn(f.c.transactions, "insert");
      await expect(bank.syncTransactions(account, 90)).rejects.toThrow(IntegrationError);
      expect(insert).not.toHaveBeenCalled();
    });

    it(`${provider}: link status tells expired consent from service errors`, async () => {
      const f = await fresh();
      await f.c.settings.set(`${provider}_eb_session_id`, "session");
      const bank = bankOf(f.c, provider);
      for (const [code, expected] of [["EXPIRED_SESSION", "expired"], ["CLOSED_SESSION", "expired"], ["SESSION_DOES_NOT_EXIST", "expired"],
        ["ASPSP_TIMEOUT", "unknown"], ["UNAUTHORIZED_ACCESS", "unknown"]]) {
        bank.client.get = vi.fn().mockRejectedValue(apiError(json(422, { error: code, message: code })));
        expect((await bank.linkStatus()).status).toBe(expected);
      }
      bank.client.get = vi.fn().mockResolvedValue({ status: "AUTHORIZED", accounts: ["uid"], access: { valid_until: "2026-12-01T00:00:00Z" } });
      const active = await bank.linkStatus();
      expect([active.status, active.valid_until]).toEqual(["active", "2026-12-01T00:00:00Z"]);
    });
  }

  it("the BBVA floor still prevents re-importing the Excel-covered period", async () => {
    const f = await fresh();
    const account = await f.account("Test bank", "EUR", "liquid");
    await f.c.settings.set("bbva_eb_account_uid", "test-uid");
    await f.c.settings.set("bbva_eb_tx_date_from", f.today);
    const bank = bankOf(f.c, "bbva");
    bank.client.get = vi.fn().mockResolvedValue({ transactions: [] });
    await bank.syncTransactions(account, 90);
    expect(bank.client.get.mock.calls[0][1].date_from).toBe(f.today);
  });

  it("a repeated continuation key fails instead of looping", async () => {
    const f = await fresh();
    const client = bankOf(f.c, "bbva").client;
    client.get = vi.fn().mockResolvedValue({ transactions: [], continuation_key: "same-page" });
    const err = await client.transactions("uid", "2026-01-01", "2026-01-02").catch((e: IntegrationError) => e);
    expect([err.status, client.get.mock.calls.length]).toEqual([502, 2]);
  });

  it("retries temporary errors but not expired sessions, and never retries a code exchange", async () => {
    const f = await fresh();
    const client = bankOf(f.c, "bbva").client;
    client.headers = async () => ({});
    const get = vi.spyOn(f.w.web, "get").mockRejectedValueOnce(new TransportError("offline")).mockResolvedValueOnce(json(503))
      .mockResolvedValueOnce(json(200, { ok: true }));
    expect(await client.get("/aspsps")).toEqual({ ok: true });
    expect(get).toHaveBeenCalledTimes(3);
    get.mockReset().mockResolvedValue(json(422, { error: "EXPIRED_SESSION" }));
    const err = await client.get("/sessions/test").catch((e: IntegrationError) => e);
    expect([err.code, get.mock.calls.length]).toEqual(["EXPIRED_SESSION", 1]);
    const post = vi.spyOn(f.w.web, "post").mockRejectedValue(new TransportError("timeout"));
    const perr = await client.post("/sessions", { code: "single-use" }).catch((e: IntegrationError) => e);
    expect([perr.status, post.mock.calls.length]).toEqual([503, 1]);
  });

  it("a transactions failure still updates the balance", async () => {
    const balances = vi.fn().mockResolvedValue({ inserted: 1 });
    const err = await runSteps([["Transactions", () => Promise.reject(new IntegrationError(502, "period invalid"))], ["Balance", balances]])
      .catch((e: Error) => e);
    expect(balances).toHaveBeenCalledOnce();
    expect(String(err)).toMatch(/Balance: 1 imported/);
    expect(String(err)).toMatch(/period invalid/);
  });
});

describe("Interactive Brokers", () => {
  const ib = (c: Container) => c.ib as any;

  it("retries report generation, not expired tokens", async () => {
    const f = await fresh();
    ib(f.c).fetchOnce = vi.fn().mockRejectedValueOnce(new IntegrationError(503, "temporary")).mockResolvedValueOnce("<FlexQueryResponse/>");
    expect(await ib(f.c).fetchStatement("token", "query")).toBe("<FlexQueryResponse/>");
    expect(ib(f.c).fetchOnce).toHaveBeenCalledTimes(2);
    ib(f.c).fetchOnce = vi.fn().mockRejectedValue(new IntegrationError(400, "expired"));
    await expect(ib(f.c).fetchStatement("token", "query")).rejects.toThrow(IntegrationError);
    expect(ib(f.c).fetchOnce).toHaveBeenCalledOnce();
  });

  for (const [code, status] of [["1001", 503], ["1009", 503], ["1012", 400], ["1015", 400]] as [string, number][]) {
    it(`classifies error ${code}`, () => {
      let err: IntegrationError | null = null;
      try {
        flexError(parseXml(`<Response><ErrorCode>${code}</ErrorCode></Response>`));
      } catch (e) {
        err = e as IntegrationError;
      }
      expect(err!.status).toBe(status);
      if (status === 400) expect(err!.message).toMatch(/Replace the Flex Web Service token/);
    });
  }

  it("uses the documented endpoints and accepts a lowercase url", async () => {
    const f = await fresh();
    f.w.web.add("GET", "https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/SendRequest",
      { text: "<Response><Status>Success</Status><ReferenceCode>ref</ReferenceCode><url>https://ndcdyn.interactivebrokers.com/Universal/servlet/FlexStatementService.GetStatement</url></Response>" });
    f.w.web.add("GET", "https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/GetStatement", { text: "<FlexQueryResponse/>" });
    expect(await ib(f.c).fetchOnce("test-token", "test-query")).toBe("<FlexQueryResponse/>");
  });

  it("retries a timed-out poll with the same reference", async () => {
    const f = await fresh();
    const read = vi.spyOn(f.w.web, "read")
      .mockResolvedValueOnce(new TextEncoder().encode("<Response><Status>Success</Status><ReferenceCode>ref</ReferenceCode><Url>https://example.test/GetStatement</Url></Response>"))
      .mockRejectedValueOnce(new TransportError("The read operation timed out"))
      .mockResolvedValueOnce(new TextEncoder().encode("<FlexQueryResponse/>"));
    expect(await ib(f.c).fetchStatement("synthetic-token", "query")).toBe("<FlexQueryResponse/>");
    expect(read).toHaveBeenCalledTimes(3);
    expect(read.mock.calls[1][0]).toBe(read.mock.calls[2][0]);
  });

  for (const status of [0, 503]) {
    it(`bounds and redacts transport retries (${status || "network"})`, async () => {
      const f = await fresh();
      f.w.web.add("GET", "https://ndcdyn.interactivebrokers.com/", status ? { status } : { error: "<urlopen error https://example.test/?t=synthetic-token>" });
      const read = vi.spyOn(f.w.web, "read");
      const err = await ib(f.c).fetchStatement("synthetic-token", "query").catch((e: IntegrationError) => e);
      expect([read.mock.calls.length, err.status, err.message.includes("synthetic-token")]).toEqual([3, 502, false]);
    });
  }

  it("does not retry a permanent HTTP error", async () => {
    const f = await fresh();
    f.w.web.add("GET", "https://ndcdyn.interactivebrokers.com/", { status: 403 });
    const read = vi.spyOn(f.w.web, "read");
    await expect(ib(f.c).fetchStatement("synthetic-token", "query")).rejects.toThrow(IntegrationError);
    expect(read).toHaveBeenCalledOnce();
  });

  it("a transactions failure still updates the NAV", async () => {
    const f = await fresh();
    await f.c.settings.set("ib_account_id", "1");
    ib(f.c).syncTransactions = vi.fn().mockRejectedValue(new IntegrationError(502, "temporary timeout"));
    ib(f.c).syncNav = vi.fn().mockResolvedValue({ inserted: 1 });
    const err = await f.c.ib.sync().catch((e: Error) => e);
    expect(ib(f.c).syncNav).toHaveBeenCalledWith(1);
    expect(String(err)).toMatch(/NAV: 1 imported\./);
    expect(String(err)).toMatch(/Transactions: temporary timeout/);
  });
});
