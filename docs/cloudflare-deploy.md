# Deploying Fuoco to Cloudflare (Worker + D1)

`backend/` is the wrangler project: a TypeScript Worker on D1 that serves the
built frontend as static assets. The config template is
`backend/wrangler.example.toml`. Copy it to `backend/wrangler.toml`, which is
gitignored and holds your database id. The same code runs locally under Node
(`make local`), so there is nothing Worker-specific to build.

It runs on the **free plan**. On the live data (2026-11-30), most requests use
0–30 ms of CPU, and the Spostamenti pages use 2–30 ms once their trips are
computed. Computing every trip takes about 1 s of CPU, once after the data
changes; the result is stored in D1 (`_trips_cache`), so new isolates read it.

## Before you start

- Node 22.13+ and `make install`. That installs wrangler in `backend/node_modules`.
- The frontend build: `make build` writes `backend/public/`.

## 1. Try it locally (local D1, synthetic data)

```bash
cd backend && cp wrangler.example.toml wrangler.toml
npx wrangler d1 migrations apply fuoco --local
```

Create `backend/.dev.vars` (gitignored) with local-only values:

```
FERNET_KEY=<32 random bytes, url-safe base64>
ALLOW_UNAUTHENTICATED=true
```

Then run `npx wrangler dev`.

The same app on Node with a SQLite file is often handier:

```bash
make demo-db DB=/tmp/fuoco-demo.db
DB_PATH=/tmp/fuoco-demo.db make local
```

To test the cron locally, run `npx wrangler dev --test-scheduled`, then open
`/cdn-cgi/handler/scheduled?cron=*/30+*+*+*+*`.

## 2. Create the D1 database

```bash
cd backend
npx wrangler login
npx wrangler d1 create fuoco             # put the database_id in backend/wrangler.toml
npx wrangler d1 migrations apply fuoco --remote
```

## 3. Move data between local and online (optional)

The local server's database has the same schema. From local to D1:

```bash
npm run export-sql -- ../finances.db /tmp/fuoco-export.sql    # rows only, parents first (0600)
npx wrangler d1 execute fuoco --remote --file /tmp/fuoco-export.sql
rm /tmp/fuoco-export.sql
```

From D1 to a local file (for example, to work offline on a copy):

```bash
npx wrangler d1 export fuoco --remote --output /tmp/fuoco-d1.sql
sqlite3 /tmp/fuoco-copy.db < /tmp/fuoco-d1.sql && rm /tmp/fuoco-d1.sql
DB_PATH=/tmp/fuoco-copy.db make local
```

Each dump holds everything, location history included: keep it out of git
(`*.sql` is gitignored) and delete it after use.

Secret settings stay encrypted with the local key, so give the Worker the
same key:

```bash
npx wrangler secret put FERNET_KEY < ../finances.db.key
```

Starting empty instead? Put any new key there (32 random bytes, url-safe
base64). Never set `ALLOW_UNAUTHENTICATED` in production.

## 4. Protect it with Cloudflare Access (required)

The app has no login of its own. The Worker refuses every `/api` request
(403) until Access is configured, so deploying first is safe.

1. In Zero Trust → Access → Applications, add a **self-hosted** application
   for the Worker's hostname. Use a custom domain or
   `fuoco.<you>.workers.dev`, and turn on Access for workers.dev in the
   Worker's settings.
2. Allow only your own email (one-time PIN or your identity provider).
3. Store your **team domain** (`<team>.cloudflareaccess.com`) and the
   application's **AUD tag** as Worker secrets, so account identifiers stay
   out of this public repo:
   ```bash
   npx wrangler secret put ACCESS_TEAM_DOMAIN
   npx wrangler secret put ACCESS_AUD
   ```

On every API request, behind the Access login at the edge, the Worker checks
the `Cf-Access-Jwt-Assertion` token: signature, audience, issuer and expiry.

**MCP for outside AI clients** is at `POST /api/mcp`, behind the same Access
application. A client that can't log in through a browser needs an Access
**service token** and a policy that allows it (Service Auth). The client then
sends `CF-Access-Client-Id` and `CF-Access-Client-Secret` headers, for
example with `npx mcp-remote https://<host>/api/mcp --header ...`.

## 5. Deploy

```bash
make deploy          # builds the frontend, then wrangler deploy from backend/
```

Before a deploy, `npx wrangler deploy --dry-run --outdir /tmp/fuoco-bundle`
shows the bundle: about 2.6 MB, 1.2 MB gzipped, most of it the offline
geodata.

To roll back to an earlier version, run `npx wrangler rollback <version-id>`.
`npx wrangler deployments list` shows the versions.

## 6. After the first deploy

- **Enable Banking (Revolut, BBVA).** The app sends `<origin>/connections` as
  the redirect URL. Add `https://<your hostname>/connections` to your Enable
  Banking application's allowed redirect URLs.
- **Time zone.** `TIMEZONE` in `wrangler.toml` (default `Europe/Rome`) decides
  "today" for budgets, reviews and syncs.
- **Auto-sync.** A Cron Trigger every 30 minutes syncs at most one due
  integration per run, so each gets a whole invocation's CPU.
- **Logs.** Workers Logs (observability) is off on purpose: `/api/movements`
  URLs carry dates and area keys. If you turn logs on, keep those URLs out.
  `npx wrangler tail` shows live requests with their CPU time.

## Limits to keep in mind

- **D1 statements.** Bulk inserts are packed into multi-row statements under
  D1's 100-parameter limit: 10 transactions or 6 Timeline segments per
  statement.
- **Large Timeline imports** are streamed, but a multi-year export is many
  statements. Import it on the local server and copy the data, or split the
  file.
- **Memory.** 128 MB per isolate. `GET /api/transactions` without filters
  returns every row.
