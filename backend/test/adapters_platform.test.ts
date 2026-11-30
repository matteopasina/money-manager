/** Platform adapters: HTTP client, LLM client, Binance signing, RS256 signing,
 * the Enable Banking token cache, start-up seeding and the local clock. */
import { describe, expect, it } from "vitest";
import { ZonedClock } from "../src/clock";
import { FetchHttpClient, DEFAULT_USER_AGENT, HttpStatusError } from "../src/http";
import { BinanceRestClient } from "../src/integrations/binance";
import { resetTokenCache } from "../src/integrations/enableBanking";
import { urlencode } from "../src/integrations/msft";
import { HttpLlmClient, PROVIDERS, route } from "../src/llm";
import { pkcs8Der, webCryptoRs256 } from "../src/rs256";
import { SEED_MARKER } from "../src/init";
import { fresh } from "./helpers";
import { testPrivateKey } from "./integrations";

describe("HTTP client", () => {
  it("adds params, a default User-Agent and JSON bodies; read raises on errors", async () => {
    const calls: [string, RequestInit][] = [];
    const http = new FetchHttpClient(async (url, init) => {
      calls.push([String(url), init!]);
      return String(url).endsWith("/missing") ? new Response("no", { status: 404, statusText: "Not Found" }) : Response.json({ ok: true, url: String(url) });
    });
    const r = await http.get("https://example.test/a?x=1", { headers: { H: "v" }, params: { b: "2 3" } });
    expect([r.is_success, (r.json() as any).url]).toEqual([true, "https://example.test/a?x=1&b=2+3"]);
    expect(calls.at(-1)![1].headers).toEqual({ H: "v", "User-Agent": DEFAULT_USER_AGENT });
    await http.get("https://example.test/b", { headers: { "user-agent": "Mozilla/5.0" } });
    expect(calls.at(-1)![1].headers).toEqual({ "user-agent": "Mozilla/5.0" });
    await http.post("https://example.test/c", { json: { k: 1 } });
    expect([calls.at(-1)![1].body, (calls.at(-1)![1].headers as Record<string, string>)["Content-Type"]]).toEqual(['{"k":1}', "application/json"]);
    expect(new TextDecoder().decode(await http.read("https://example.test/r")).startsWith('{"ok"')).toBe(true);
    const err = await http.read("https://example.test/missing").catch((e) => e);
    expect([err instanceof HttpStatusError, err.status, err.message]).toEqual([true, 404, "HTTP Error 404: Not Found"]);
  });
});

describe("LLM client", () => {
  for (const [model, base, name] of [["gpt-6-luna", PROVIDERS.openai, "gpt-6-luna"], ["openai/gpt-6-luna", PROVIDERS.openai, "gpt-6-luna"],
    ["anthropic/claude-x", PROVIDERS.anthropic, "claude-x"], ["claude-x", PROVIDERS.anthropic, "claude-x"],
    ["gemini/gemini-2.0-flash", PROVIDERS.gemini, "gemini-2.0-flash"], ["unknown/model", PROVIDERS.openai, "unknown/model"]]) {
    it(`routes ${model}`, () => expect(route(model)).toEqual([base, name]));
  }

  it("speaks OpenAI chat completions, without LiteLLM-only arguments", async () => {
    const f = await fresh();
    f.w.web.add("POST", `${PROVIDERS.openai}/chat/completions`, { json: { choices: [{ finish_reason: "tool_calls", message: {
      tool_calls: [{ id: "c1", type: "function", function: { name: "get_schema", arguments: "{}" } }] } }] } });
    const out = await new HttpLlmClient(f.w.web).complete({ model: "openai/gpt-6-luna", messages: [], api_key: "test-key", allowed_openai_params: ["x"] });
    const call: any = f.w.web.calls[0];
    expect([call.auth, call.json.model, "allowed_openai_params" in call.json, "api_key" in call.json]).toEqual([true, "gpt-6-luna", false, false]);
    expect([out.choices[0].finish_reason, out.choices[0].message.content, out.choices[0].message.tool_calls![0].function.name]).toEqual(["tool_calls", null, "get_schema"]);
  });

  it("sends nothing without a key", async () => {
    const f = await fresh();
    await expect(new HttpLlmClient(f.w.web).complete({ model: "gpt-6-luna", messages: [] })).rejects.toThrow(/API key/);
    expect(f.w.web.calls).toEqual([]);
  });
});

describe("Binance REST", () => {
  it("signs like python-binance", async () => {
    const f = await fresh();
    f.w.web.add("GET", "https://api.binance.com/sapi/v1/capital/deposit/hisrec", { json: [] });
    await new BinanceRestClient(f.w.web, f.c.clock, "test-key", "test-secret").get_deposit_history({ startTime: 123 });
    const url = new URL(String((f.w.web.calls[0] as any).url));
    const stamp = String(f.w.now);
    expect([url.searchParams.get("startTime"), url.searchParams.get("timestamp")]).toEqual(["123", stamp]);
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("test-secret"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const expected = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(urlencode({ startTime: 123, timestamp: stamp }))))]
      .map((b) => b.toString(16).padStart(2, "0")).join("");
    expect(url.searchParams.get("signature")).toBe(expected);
  });

  it("reports API errors with Binance's message", async () => {
    const f = await fresh();
    f.w.web.add("GET", "https://api.binance.com/api/v3/account", { status: 401, json: { code: -2015, msg: "Invalid API-key" } });
    await expect(new BinanceRestClient(f.w.web, f.c.clock, "k", "s").get_account({})).rejects.toThrow("APIError(code=401): Invalid API-key");
  });
});

/** PKCS#1 ("RSA PRIVATE KEY") from a PKCS#8 PEM: the key inside the OCTET STRING. */
function pkcs1Pem(pkcs8: string): string {
  const der = pkcs8Der(pkcs8);
  let i = der.length;
  for (let p = 0; p < der.length - 4; p++) if (der[p] === 0x04 && der[p + 1] === 0x82) { i = p; break; }
  const len = (der[i + 2] << 8) | der[i + 3];
  const body = der.slice(i + 4, i + 4 + len);
  return `-----BEGIN RSA ${"PRIVATE"} KEY-----\n${btoa(String.fromCharCode(...body)).match(/.{1,64}/g)!.join("\n")}\n-----END RSA ${"PRIVATE"} KEY-----\n`;
}

describe("RS256", () => {
  for (const format of ["pkcs8", "pkcs1"]) {
    it(`signs JWTs that verify (${format})`, async () => {
      const pem8 = await testPrivateKey();
      const pem = format === "pkcs8" ? pem8 : pkcs1Pem(pem8);
      const payload = { iss: "enablebanking.com", aud: "api.enablebanking.com", iat: 1, exp: 2 };
      const token = await webCryptoRs256(payload, pem, "test-app");
      const [h, p, s] = token.split(".");
      const dec = (x: string) => JSON.parse(atob(x.replace(/-/g, "+").replace(/_/g, "/")));
      expect([dec(h).kid, dec(h).alg, dec(p)]).toEqual(["test-app", "RS256", payload]);
      const priv = await crypto.subtle.importKey("pkcs8", pkcs8Der(pem8), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, true, ["sign"]);
      const jwk = await crypto.subtle.exportKey("jwk", priv) as JsonWebKey;
      const pub = await crypto.subtle.importKey("jwk", { kty: "RSA", n: jwk.n, e: jwk.e }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
      const sig = Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "==".slice(0, (4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));
      expect(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", pub, sig, new TextEncoder().encode(`${h}.${p}`))).toBe(true);
    });
  }
});

describe("Enable Banking token", () => {
  it("is reused until five minutes before expiry, and renewed for new credentials", async () => {
    resetTokenCache();
    const f = await fresh();
    await f.c.settings.set("enablebanking_application_id", "test-app");
    await f.c.settings.set("enablebanking_private_key", await testPrivateKey());
    const client = (f.c.banks.bbva as any).client;
    const first = await client.headers();
    expect(await client.headers()).toEqual(first);
    f.w.tick(3600_000 - 299_000);
    const c2 = await f.w.container();
    expect(await (c2.banks.bbva as any).client.headers()).not.toEqual(first);
    await c2.settings.set("enablebanking_application_id", "other-app");
    const third = await (c2.banks.bbva as any).client.headers();
    expect(third.Authorization).not.toBe(first.Authorization);
  });
});

describe("start-up and clock", () => {
  it("seeds once per version and keeps the marker out of the settings", async () => {
    const f = await fresh();
    const marker = await f.w.sql<{ value: string }>("SELECT value FROM app_settings WHERE key = ?", SEED_MARKER);
    expect(marker.length).toBe(1);
    expect(SEED_MARKER in await f.c.settings.stored()).toBe(false);
    expect((await f.c.categories.all()).length).toBe(18);
  });

  it("gives the local day in the configured timezone", () => {
    const clock = new ZonedClock("Europe/Rome", () => new Date("2026-11-15T23:30:00Z"));
    expect([clock.today(), clock.localNowIso(), clock.nowIso()]).toEqual(["2026-11-16", "2026-11-16T00:30:00", "2026-11-15T23:30:00+00:00"]);
  });
});
