/** Cloudflare Worker entry point: /api/* runs here, every other path is a
 * static asset (wrangler.toml run_worker_first). */
import { createApp } from "./app";
import type { Env } from "./context";

const app = createApp();

export default {
  fetch: app.fetch,
} satisfies ExportedHandler<Env>;
