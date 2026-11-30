import { expect } from "vitest";
import type { World } from "./demo";

/** The stored value decrypts back with the store's key (the app can read what it wrote). */
export async function decryptCheck(w: World, key: string, expected: string) {
  const stored = (await w.sql<{ value: string }>("SELECT value FROM app_settings WHERE key = ?", key))[0].value;
  expect(await w.secrets.decrypt(stored)).toBe(expected);
}
