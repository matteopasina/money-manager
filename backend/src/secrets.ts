/** Credential settings are encrypted at rest with Fernet, keyed by FERNET_KEY
 * (a Worker secret online, the key file beside the database locally). Tokens
 * are standard Fernet, so values written by the earlier Python backend stay readable. */
export const SECRET_SETTINGS = new Set(["enablebanking_private_key", "binance_api_secret", "ib_token", "llm_api_key"]);
export const SECRET_MASK = "__secret__";
const ENC_PREFIX = "enc:";

export interface SecretStore {
  encrypt(value: string): Promise<string>;
  decrypt(stored: string): Promise<string>;
  isEncrypted(stored: string): boolean;
}

const fromB64url = (s: string): Uint8Array => {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0));
};
const toB64url = (b: Uint8Array): string => {
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_");   // keeps "=" padding, like urlsafe_b64encode
};

export class FernetSecretStore implements SecretStore {
  private keys?: Promise<{ sign: CryptoKey; enc: CryptoKey }>;

  /** `nowSeconds` stamps new tokens (Fernet stores the creation time). */
  constructor(private readonly key: string | undefined, private readonly nowSeconds: () => number = () => Date.now() / 1000,
              private readonly randomIv: () => Uint8Array = () => crypto.getRandomValues(new Uint8Array(16))) {}

  private material() {
    if (!this.key?.trim()) throw new Error("Set the FERNET_KEY secret (wrangler secret put FERNET_KEY)");
    this.keys ??= (async () => {
      const raw = fromB64url(this.key!.trim());
      if (raw.length !== 32) throw new Error("FERNET_KEY must be 32 url-safe base64-encoded bytes");
      return {
        sign: await crypto.subtle.importKey("raw", raw.slice(0, 16), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]),
        enc: await crypto.subtle.importKey("raw", raw.slice(16), { name: "AES-CBC" }, false, ["encrypt", "decrypt"]),
      };
    })();
    return this.keys;
  }

  async encrypt(value: string): Promise<string> {
    const { sign, enc } = await this.material();
    const iv = this.randomIv();
    const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CBC", iv }, enc, new TextEncoder().encode(value)));
    const head = new Uint8Array(25 + cipher.length);
    head[0] = 0x80;
    new DataView(head.buffer).setBigUint64(1, BigInt(Math.floor(this.nowSeconds())));
    head.set(iv, 9);
    head.set(cipher, 25);
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", sign, head));
    const token = new Uint8Array(head.length + 32);
    token.set(head);
    token.set(mac, head.length);
    return ENC_PREFIX + toB64url(token);
  }

  async decrypt(stored: string): Promise<string> {
    if (!stored.startsWith(ENC_PREFIX)) return stored;   // legacy plaintext (encrypted on start-up)
    const { sign, enc } = await this.material();
    try {
      const token = fromB64url(stored.slice(ENC_PREFIX.length));
      if (token.length < 57 || token[0] !== 0x80) return "";
      const body = token.slice(0, token.length - 32);
      if (!(await crypto.subtle.verify("HMAC", sign, token.slice(token.length - 32), body))) return "";
      const plain = await crypto.subtle.decrypt({ name: "AES-CBC", iv: body.slice(9, 25) }, enc, body.slice(25));
      return new TextDecoder().decode(plain);
    } catch {
      return "";   // key lost/replaced: treat as unset rather than crash
    }
  }

  isEncrypted(stored: string): boolean {
    return stored.startsWith(ENC_PREFIX);
  }
}
