import { describe, expect, it } from "vitest";
import { FernetSecretStore } from "../src/secrets";
import fixture from "./fixtures/demo.json";

// A vector made by Python's cryptography package with a throwaway key, stored as
// its parts: the store must read tokens from other Fernet implementations.
const v = fixture.fernet_vector;
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_");
const hex = (h: string) => Uint8Array.from(h.match(/../g)!, (x) => parseInt(x, 16));
const key = b64url(new TextEncoder().encode(v.material_half.repeat(2)));
const raw = new Uint8Array([0x80, ...new Uint8Array(new BigUint64Array([BigInt(v.timestamp)]).buffer).reverse(),
  ...new TextEncoder().encode(v.iv_text), ...hex(v.ciphertext_hex), ...hex(v.hmac_hex)]);
const token = `enc:${b64url(raw)}`;
const otherKey = btoa("fedcba9876543210fedcba9876543210").replace(/\+/g, "-").replace(/\//g, "_");

describe("FernetSecretStore", () => {
  it("round-trips and matches Python's tokens byte for byte", async () => {
    const store = new FernetSecretStore(key, () => v.timestamp, () => new TextEncoder().encode(v.iv_text));
    expect(await store.encrypt(v.plaintext)).toBe(token);
    expect(await store.decrypt(token)).toBe(v.plaintext);
  });

  it("reads a lost key as unset and passes legacy plaintext through", async () => {
    const other = new FernetSecretStore(otherKey);
    expect(await other.decrypt(token)).toBe("");
    expect(await other.decrypt("plain")).toBe("plain");
  });

  it("refuses to work without FERNET_KEY", async () => {
    await expect(new FernetSecretStore(undefined).encrypt("x")).rejects.toThrow(/FERNET_KEY/);
  });
});
