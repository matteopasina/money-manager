/** Cloudflare Worker entry point: /api/* runs here, every other path is a
 * static asset (wrangler.toml run_worker_first). */
import citiesGz from "../../backend/geodata/cities15000.tsv.gz";
import countriesGeojson from "../../backend/geodata/countries.geojson";
import { createApp, runScheduled } from "./app";
import { ZonedClock } from "./clock";
import type { Env, Ports } from "./context";
import { FetchHttpClient } from "./http";
import { BinanceRestClient } from "./integrations/binance";
import { HttpLlmClient } from "./llm";
import { webCryptoRs256 } from "./rs256";
import { FernetSecretStore } from "./secrets";

const files: Record<string, ArrayBuffer> = { "cities15000.tsv.gz": citiesGz, "countries.geojson": countriesGeojson };
const resources = { readBytes: async (name: string) => (files[name] ? new Uint8Array(files[name]) : null) };
const http = new FetchHttpClient();
let secrets: [string | undefined, FernetSecretStore] | null = null;

function ports(env: Env): Ports {
  const clock = new ZonedClock(env.TIMEZONE || "UTC");
  if (!secrets || secrets[0] !== env.FERNET_KEY) secrets = [env.FERNET_KEY, new FernetSecretStore(env.FERNET_KEY)];
  return {
    clock, secrets: secrets[1], http, llm: new HttpLlmClient(http), rs256: webCryptoRs256, resources,
    binanceClient: (key, secret) => new BinanceRestClient(http, clock, key, secret),
    sleep: (s) => new Promise((resolve) => setTimeout(resolve, s * 1000)),
  };
}

const app = createApp({ ports });

export default {
  fetch: app.fetch,
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(runScheduled(env, ports(env)).then((r) => console.log(`cron: ${JSON.stringify(r.map((x) => [x.id, x.result]))}`)));
  },
} satisfies ExportedHandler<Env>;
