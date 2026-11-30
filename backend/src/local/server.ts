/** The app on your own computer: the Worker's code under Node, on a local
 * SQLite file (DB_PATH, default ./finances.db), serving the built frontend.
 *
 *   npm run local             # http://127.0.0.1:8787, only reachable from this machine
 */
import { serve } from "@hono/node-server";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { createApp, runScheduled } from "../app";
import { BACKEND, openLocal } from "./runtime";

const local = openLocal();
const PUBLIC = join(BACKEND, "public");
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".woff": "font/woff", ".ttf": "font/ttf",
  ".map": "application/json", ".txt": "text/plain; charset=utf-8", ".wasm": "application/wasm",
  ".png": "image/png", ".json": "application/json", ".woff2": "font/woff2", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json",
};

/** The built frontend (npm run build in frontend/); client-side routes get index.html. */
const assets = {
  fetch: async (req: Request): Promise<Response> => {
    const path = normalize(decodeURIComponent(new URL(req.url).pathname)).replace(/^(\.\.[/\\])+/, "");
    let file = join(PUBLIC, path);
    if (!existsSync(file) || statSync(file).isDirectory()) file = join(PUBLIC, "index.html");
    if (!existsSync(file)) return new Response("Build the frontend first: cd frontend && npm run build", { status: 404 });
    return new Response(readFileSync(file), { headers: { "content-type": TYPES[extname(file)] ?? "application/octet-stream" } });
  },
} as unknown as Fetcher;

// No Cloudflare Access in front: the server listens on loopback only (HOST=0.0.0.0 in the container).
const app = createApp({ ports: () => local.ports(), authorise: async () => true });
const env = { ...local.env, ASSETS: assets };
const port = Number(process.env.PORT || 8787);
serve({ fetch: (req) => app.fetch(req, env), port, hostname: process.env.HOST || "127.0.0.1" }, () => {
  console.log(`Fuoco on http://${process.env.HOST || "127.0.0.1"}:${port} (database ${local.dbPath}${local.migrated.length ? `, applied ${local.migrated.join(", ")}` : ""})`);
});

// Auto-sync, as the Worker's cron does: shortly after start, then every 30 minutes (one due integration per run).
const tick = () => runScheduled(env, local.ports())
  .then((r) => r.filter((x) => x.result === "success" || x.result === "error").forEach((x) => console.log(`auto-sync ${x.id}: ${x.result}`)))
  .catch((err) => console.error(`auto-sync failed: ${(err as Error).message}`));
setTimeout(tick, 10_000);
setInterval(tick, 30 * 60_000);
