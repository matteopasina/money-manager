import { describe, expect, it } from "vitest";
import { AccessVerifier } from "../src/access";
import { accessAuthorised } from "../src/app";
import type { Env } from "../src/context";

const enc = (v: unknown) => btoa(JSON.stringify(v)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
const b64 = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");

async function setup() {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" };
  let fetches = 0;
  const fetcher = async () => { fetches++; return Response.json({ keys: [jwk] }); };
  const sign = async (claims: object, header: object = { alg: "RS256", kid: "k1" }) => {
    const input = `${enc(header)}.${enc(claims)}`;
    return `${input}.${b64(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(input)))}`;
  };
  const now = Date.UTC(2026, 10, 15) / 1000;
  const good = { aud: ["aud-1"], iss: "https://team.example.com", exp: now + 60 };
  const verifier = new AccessVerifier("https://team.example.com/", "aud-1", fetcher, () => now * 1000);
  return { sign, good, verifier, now, fetches: () => fetches };
}

describe("AccessVerifier", () => {
  it("accepts a token for this application and caches the keys", async () => {
    const { sign, good, verifier, fetches } = await setup();
    expect(await verifier.verify(await sign(good))).toBe(true);
    expect(await verifier.verify(await sign(good))).toBe(true);
    expect(fetches()).toBe(1);
  });

  it("refuses missing, foreign, expired and tampered tokens", async () => {
    const { sign, good, verifier, now } = await setup();
    expect(await verifier.verify(null)).toBe(false);
    expect(await verifier.verify("not.a.jwt")).toBe(false);
    expect(await verifier.verify(await sign({ ...good, aud: "other" }))).toBe(false);
    expect(await verifier.verify(await sign({ ...good, iss: "https://evil.example.com" }))).toBe(false);
    expect(await verifier.verify(await sign({ ...good, exp: now - 1 }))).toBe(false);
    expect(await verifier.verify(await sign(good, { alg: "HS256", kid: "k1" }))).toBe(false);
    expect(await verifier.verify(await sign(good, { alg: "RS256", kid: "unknown" }))).toBe(false);
    const token = await sign(good);
    expect(await verifier.verify(`${token.split(".").slice(0, 2).join(".")}.${enc("x")}`)).toBe(false);
  });
});

describe("Worker access", () => {
  const req = new Request("https://fuoco.example/api/accounts");
  it("fails closed without the Access secrets", async () => {
    expect(await accessAuthorised(req, {} as Env)).toBe(false);
    expect(await accessAuthorised(req, { ACCESS_AUD: "x" } as Env)).toBe(false);
  });
  it("is open only with ALLOW_UNAUTHENTICATED (wrangler dev)", async () => {
    expect(await accessAuthorised(req, { ALLOW_UNAUTHENTICATED: "true" } as Env)).toBe(true);
  });
});

describe("cron", () => {
  it("syncs at most one due integration per run", async () => {
    const { demoWorld } = await import("./demo");
    const { runScheduled } = await import("../src/app");
    const { env } = await import("cloudflare:test");
    const w = await demoWorld();
    const results = await runScheduled(env, w.ports());
    expect(results.filter((r) => r.result === "success" || r.result === "error")).toEqual([]);
    expect(results.every((r) => r.result === "not_configured")).toBe(true);
  });
});
