# Deploying Fuoco to Cloudflare (Python Worker + D1)

The same backend runs locally (SQLite, uvicorn) and on Cloudflare (a Python
Worker on D1). What differs is wired in two places:

- `backend/cloudflare/`: the Workers adapters for each port.
- `cloudflare/`: the wrangler project, with `wrangler.example.toml` (copied to a
  gitignored `wrangler.toml` that holds your database id), the Worker
  dependencies, the entry point and the D1 migrations.

Nothing here is deployed yet. These steps need your Cloudflare account.

## Before you start

- **Workers Paid plan.** The free plan does not fit:
  - 10 ms CPU per request, while the assistant review and the movement pages
    take 100–400 ms.
  - 50 D1 queries per request, while the trips and highlights endpoints issue
    up to about 140 on a large history.
- `uv` and Node 20+. `make worker-dev` installs the pinned wrangler into
  `cloudflare/node_modules`.
- The frontend build: `cd frontend && npm install && npm run build` writes
  `backend/static/dist/`. wrangler serves it as static assets.

## 1. Build and try it locally

```bash
make worker-build                       # copies backend/ → cloudflare/src/backend, writes migrations/0001_init.sql
cd cloudflare && npm install            # pinned wrangler
npx wrangler d1 migrations apply fuoco --local
```

Create `cloudflare/.dev.vars` (gitignored). It holds local-only values:

```
FERNET_KEY=<a key from: .venv/bin/python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())">
ALLOW_UNAUTHENTICATED=true
```

Load synthetic data and run it:

```bash
DB_PATH=/tmp/fuoco-demo.db .venv/bin/python scripts/seed_demo_db.py
.venv/bin/python scripts/export_d1.py /tmp/fuoco-demo.db /tmp/fuoco-demo.sql
cd cloudflare && npx wrangler d1 execute fuoco --local --file /tmp/fuoco-demo.sql
uv run pywrangler dev --port 8789        # http://localhost:8789
```

To test cron locally, start with `--test-scheduled`, then open
`/cdn-cgi/handler/scheduled?cron=*/30+*+*+*+*`.

## 2. Create the D1 database

```bash
cd cloudflare
npx wrangler login
npx wrangler d1 create fuoco             # put the database_id in cloudflare/wrangler.toml (gitignored)
npx wrangler d1 migrations apply fuoco --remote
```

## 3. Move your data (optional)

Run this on your own machine. The dump holds everything in `finances.db`,
location history included.

```bash
.venv/bin/python scripts/export_d1.py finances.db /tmp/fuoco-export.sql
cd cloudflare && npx wrangler d1 execute fuoco --remote --file /tmp/fuoco-export.sql
rm /tmp/fuoco-export.sql
```

Secret settings stay encrypted with your local key. Give the Worker the same
key, so they remain readable:

```bash
cd cloudflare && npx wrangler secret put FERNET_KEY < ../finances.db.key
```

Starting empty instead? Put any new Fernet key there. Never set
`ALLOW_UNAUTHENTICATED` in production.

## 4. Protect it with Cloudflare Access (required)

The app has no login of its own. The Worker refuses every `/api` request
(403) until Access is configured, so deploying first is safe.

1. Zero Trust → Access → Applications → add a **self-hosted** application
   for the Worker's hostname. Use a custom domain or `fuoco.<you>.workers.dev`,
   and turn on Access for workers.dev in the Worker's settings.
2. Allow only your own email (one-time PIN or your identity provider).
3. Store your **team domain** (`<team>.cloudflareaccess.com`) and the
   application's **AUD tag** as Worker secrets, so account identifiers stay
   out of this public repo: `npx wrangler secret put ACCESS_TEAM_DOMAIN` and
   `npx wrangler secret put ACCESS_AUD`.

The same setup from the CLI, as done for the first deploy on 2026-11-28: run
`cf zero-trust access applications create` with a `self_hosted` application
for the workers.dev hostname, the account's "Cloudflare" login method, and one
allow policy that includes only your email.

The Worker checks the `Cf-Access-Jwt-Assertion` token on every API request:
signature, audience, issuer and expiry. That is a second check, behind the
Access login at the edge.

## 5. Deploy

```bash
make worker-build
cd frontend && npm run build && cd ../cloudflare
uv run pywrangler deploy
```

Check the bundle first with `npx wrangler deploy --dry-run --outdir /tmp/fuoco-bundle`.
On 2026-11-28 it was about 21 MB, against a 64 MiB limit.

## 6. After the first deploy

- **Enable Banking (Revolut, BBVA).** The app sends
  `<origin>/connections` as the redirect URL. Add
  `https://<your hostname>/connections` to the allowed redirect URLs of your
  Enable Banking application, then link again if needed. Existing sessions
  belong to the application, not to a URL. The Worker sends no PSU IP header,
  the same as locally, so syncs count as unattended, as they do today.
- **Time zone.** `TIMEZONE` in `wrangler.toml` (default `Europe/Rome`) decides
  "today" for budgets, reviews and syncs.
- **Auto-sync.** Runs from the Cron Trigger every 30 minutes (UTC). It skips
  integrations synced within `auto_sync_interval_hours`, as the local thread
  does.
- **Logs.** Workers Logs (observability) is off on purpose. Request URLs of
  `/api/movements` carry dates and area keys, and the local server strips them
  from its access log. If you turn logs on, keep those URLs out.

## Differences from the local server

These were checked in `wrangler dev` on the synthetic DB on 2026-11-28.

| Area | Locally | On Cloudflare |
|---|---|---|
| Database | SQLite file, multi-statement transactions | D1. Each statement commits on its own; bulk writes are one atomic `batch()` |
| Numbers | `60.0` for a REAL that happens to be whole | `60`: D1 returns JavaScript numbers. The same value for the frontend |
| AI chat and insights | LiteLLM: any provider, keys from the environment too | OpenAI-compatible HTTP: openai, anthropic, gemini, mistral, groq, deepseek, openrouter, xai; key from Settings only; nothing is sent without one |
| Binance | python-binance | Signed REST calls to the same endpoints |
| Outbound HTTP | httpx and urllib | Workers `fetch` |
| Auto-sync | Thread, 30 min | Cron Trigger, 30 min |
| Secrets | Fernet key file next to the DB | `FERNET_KEY` Worker secret |
| `run_sql` (chat and MCP) | SQLite read-only connection | Statement check: one SELECT/WITH, no write keyword. D1 has no read-only connection |
| MCP server | `make mcp` (stdio, local DB) | Not deployed; it stays a local tool |

Verified identical on both:
- 44 of 45 GET endpoints; insights differs only in its timestamp;
- every file import (preview, confirm, idempotent re-import);
- 7 of 9 write flows; the other two differ only in timestamps and whole-number
  REALs;
- Timeline import, trip flags, budgets, balances, categories, encrypted
  secrets;
- the golden Binance flow over REST.

All 125 golden snapshots also pass through the D1 adapter (`make test-d1`).

## Limits to keep in mind

- **Large imports.** Bulk inserts are packed into multi-row statements, under
  D1's 100-parameter limit. That is 10 transactions or 6 Timeline segments
  per statement, and 1000 queries per request. Import a multi-year Google
  Timeline export locally, then move it with `scripts/export_d1.py`.
- **Memory.** 128 MB per isolate. `GET /api/transactions` without filters
  returns every row, which was fine at 50k rows in tests.
- **IB Flex.** It polls for the statement with `time.sleep` (2–4 s between
  tries). That counts toward the request's time, well inside the 30 s default.
