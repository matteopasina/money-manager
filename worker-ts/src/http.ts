/** Outbound HTTP (port of backend.ports.HttpClient): get/post for JSON APIs
 * (httpx locally), read for plain GETs (urllib locally). */
export class HttpStatusError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** The request never got a reply (DNS, refused, timeout). */
export class TransportError extends Error {}

export interface HttpResponse {
  status_code: number;
  is_success: boolean;
  text: string;
  /** Throws on a body that is not JSON (like httpx's .json()). */
  json(): unknown;
}

export interface HttpClient {
  get(url: string, opts?: { headers?: Record<string, string>; params?: Record<string, string>; timeout?: number }): Promise<HttpResponse>;
  post(url: string, opts?: { headers?: Record<string, string>; json?: unknown; timeout?: number }): Promise<HttpResponse>;
  /** Body of a GET; throws HttpStatusError or TransportError. */
  read(url: string, opts?: { headers?: Record<string, string>; timeout?: number }): Promise<Uint8Array>;
}

/** What urllib sends locally. Workers' fetch sends no User-Agent, and some
 * APIs refuse such requests (IB's Flex service answered 403). */
export const DEFAULT_USER_AGENT = "Python-urllib/3.14";

export const response = (status: number, body: Uint8Array): HttpResponse => {
  const text = new TextDecoder().decode(body);
  return { status_code: status, is_success: status >= 200 && status < 300, text, json: () => JSON.parse(text) };
};

export const withParams = (url: string, params?: Record<string, string>): string =>
  params && Object.keys(params).length ? `${url}${url.includes("?") ? "&" : "?"}${new URLSearchParams(params)}` : url;

export class FetchHttpClient implements HttpClient {
  constructor(private readonly fetcher: typeof fetch = (...a) => fetch(...a)) {}

  private async request(method: string, url: string, headers: Record<string, string> = {}, body?: string, timeout = 15) {
    const h = { ...headers };
    if (!Object.keys(h).some((k) => k.toLowerCase() === "user-agent")) h["User-Agent"] = DEFAULT_USER_AGENT;
    try {
      const r = await this.fetcher(url, { method, headers: h, body, signal: AbortSignal.timeout(timeout * 1000) });
      return { status: r.status, reason: r.statusText, body: new Uint8Array(await r.arrayBuffer()) };
    } catch (err) {
      throw new TransportError(String((err as Error).message ?? err));
    }
  }

  async get(url: string, opts: { headers?: Record<string, string>; params?: Record<string, string>; timeout?: number } = {}) {
    const r = await this.request("GET", withParams(url, opts.params), opts.headers, undefined, opts.timeout);
    return response(r.status, r.body);
  }

  async post(url: string, opts: { headers?: Record<string, string>; json?: unknown; timeout?: number } = {}) {
    const headers = { ...(opts.headers ?? {}) };
    let body: string | undefined;
    if (opts.json !== undefined) {
      if (!Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) headers["Content-Type"] = "application/json";
      body = JSON.stringify(opts.json);
    }
    const r = await this.request("POST", url, headers, body, opts.timeout);
    return response(r.status, r.body);
  }

  async read(url: string, opts: { headers?: Record<string, string>; timeout?: number } = {}) {
    const r = await this.request("GET", url, opts.headers, undefined, opts.timeout ?? 30);
    if (r.status < 200 || r.status >= 300) throw new HttpStatusError(r.status, `HTTP Error ${r.status}: ${r.reason}`);
    return r.body;
  }
}
