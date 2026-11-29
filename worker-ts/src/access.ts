/** Cloudflare Access check (port of backend/cloudflare/access.py): the app has
 * no login of its own, so every /api request must carry a valid Access token
 * (Cf-Access-Jwt-Assertion) for this application. Without ACCESS_TEAM_DOMAIN
 * and ACCESS_AUD the Worker refuses every API request (fail closed). */
const CACHE_MS = 3600_000;

interface Jwk extends JsonWebKey {
  kid?: string;
}

type Fetch = (url: string) => Promise<Response>;

const b64url = (s: string): Uint8Array =>
  Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));

const json = (part: string): Record<string, unknown> => JSON.parse(new TextDecoder().decode(b64url(part)));

export class AccessVerifier {
  private keys: Jwk[] | null = null;
  private fetchedAt = 0;
  readonly teamDomain: string;

  constructor(teamDomain: string, private readonly audience: string, private readonly fetcher: Fetch = (u) => fetch(u),
              private readonly nowMs: () => number = Date.now) {
    this.teamDomain = teamDomain.replace(/^https:\/\//, "").replace(/\/+$/, "");
  }

  private async jwks(refresh: boolean): Promise<Jwk[]> {
    if (refresh || !this.keys || this.nowMs() - this.fetchedAt > CACHE_MS) {
      const r = await this.fetcher(`https://${this.teamDomain}/cdn-cgi/access/certs`);
      this.keys = ((await r.json()) as { keys: Jwk[] }).keys;
      this.fetchedAt = this.nowMs();
    }
    return this.keys;
  }

  private async keyFor(kid: unknown): Promise<Jwk> {
    for (const refresh of [false, true]) {   // a rotated key: fetch the set once more
      const key = (await this.jwks(refresh)).find((k) => k.kid === kid);
      if (key) return key;
    }
    throw new Error("unknown signing key");
  }

  async verify(token: string | null | undefined): Promise<boolean> {
    if (!token) return false;
    try {
      const [h, p, s] = token.split(".");
      if (!h || !p || !s) return false;
      const header = json(h);
      if (header.alg !== "RS256") return false;
      const jwk = await this.keyFor(header.kid);
      const key = await crypto.subtle.importKey("jwk", { ...jwk, alg: "RS256", ext: true },
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
      const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64url(s), new TextEncoder().encode(`${h}.${p}`));
      if (!ok) return false;
      const claims = json(p);
      const now = this.nowMs() / 1000;
      const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
      if (!aud.includes(this.audience)) return false;
      if (claims.iss !== `https://${this.teamDomain}`) return false;
      if (typeof claims.exp === "number" && now >= claims.exp) return false;
      if (typeof claims.nbf === "number" && now < claims.nbf) return false;
      return true;
    } catch {
      return false;
    }
  }
}
