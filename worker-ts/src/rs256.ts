/** RS256 JWTs signed with WebCrypto (port of backend/cloudflare/webcrypto.py). */
export type Rs256Signer = (payload: Record<string, unknown>, privateKeyPem: string, kid: string) => Promise<string>;

const b64url = (bytes: Uint8Array): string => {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
};

const derLength = (n: number): number[] => {
  if (n < 0x80) return [n];
  const out: number[] = [];
  for (let v = n; v > 0; v >>= 8) out.unshift(v & 0xff);
  return [0x80 | out.length, ...out];
};
const tlv = (tag: number, body: Uint8Array): Uint8Array => Uint8Array.from([tag, ...derLength(body.length), ...body]);

/** WebCrypto imports PKCS#8 only; a PKCS#1 ("RSA PRIVATE KEY") PEM is wrapped. */
export function pkcs8Der(pem: string): Uint8Array {
  const body = pem.replace(/-----[A-Z ]+-----|\s/g, "");
  const der = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
  if (!pem.includes("BEGIN RSA PRIVATE KEY")) return der;
  const algorithm = Uint8Array.from([0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00]);
  return tlv(0x30, Uint8Array.from([0x02, 0x01, 0x00, ...algorithm, ...tlv(0x04, der)]));
}

export function signingInput(payload: Record<string, unknown>, kid: string): string {
  const enc = (v: unknown) => b64url(new TextEncoder().encode(JSON.stringify(v)));
  return `${enc({ alg: "RS256", kid, typ: "JWT" })}.${enc(payload)}`;
}

const keys = new Map<string, Promise<CryptoKey>>();

export const webCryptoRs256: Rs256Signer = async (payload, pem, kid) => {
  let key = keys.get(pem);
  if (!key) {
    key = (async () => {
      try {
        return await crypto.subtle.importKey("pkcs8", pkcs8Der(pem), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
      } catch {
        // PyJWT's wording for an unusable key, which the Connections page shows.
        throw new Error("Could not parse the provided public key.");
      }
    })();
    keys.set(pem, key);
    key.catch(() => keys.delete(pem));
  }
  const data = signingInput(payload, kid);
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", await key, new TextEncoder().encode(data));
  return `${data}.${b64url(new Uint8Array(signature))}`;
};
