import { describe, expect, it } from "vitest";
import { FernetSecretStore } from "../src/secrets";
import fixture from "./fixtures/demo.json";

// The vector comes from Python's cryptography (scripts/export_ts_fixture.py), with a throwaway key.
const { key, token } = fixture.fernet_vector;
const otherKey = btoa("fedcba9876543210fedcba9876543210").replace(/\+/g, "-").replace(/\//g, "_");

describe("FernetSecretStore", () => {
  it("round-trips and matches Python's tokens byte for byte", async () => {
    const store = new FernetSecretStore(key, () => 1794700000, () => new TextEncoder().encode("0123456789abcdef"));
    expect(await store.encrypt("test-value")).toBe(token);
    expect(await store.decrypt(token)).toBe("test-value");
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
