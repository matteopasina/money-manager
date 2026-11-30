# AGENTS.md

This file provides guidance to coding agents (Codex and others) working in this repository. CLAUDE.md has the same content.

## One backend, two places

`backend/` is a TypeScript app (Hono) that runs unchanged in two places:

- **Online:** a Cloudflare Worker on D1, behind Cloudflare Access. This is the source of truth for the user's data. Steps are in `docs/cloudflare-deploy.md`.
- **Locally:** Node 22.13+ on a SQLite file through `node:sqlite`. `src/local/sqlite.ts` gives that file the D1 binding's surface, so the code is identical.

`frontend/` is React 19 + TypeScript + Vite. `npm run build` writes to `backend/public/`. The Worker serves that folder as static assets, and so does the local server.

There is no Python any more. The backend began as a FastAPI app, and its behaviour is pinned by the golden snapshots described below.

## Running

```bash
make install
make local                    # http://127.0.0.1:8787 on ./finances.db (DB_PATH=... for another file)
make dev                      # backend + Vite dev server on :5173 (proxies /api to :8787)
make mcp                      # MCP over stdio on the local database
make demo-db DB=/tmp/fuoco-demo.db    # invented demo data (never the user's)
cd backend && npx wrangler dev        # the Worker locally (local D1; set ALLOW_UNAUTHENTICATED=true in .dev.vars)
make deploy                           # builds the frontend, deploys the Worker (needs backend/wrangler.toml)
```

Never use port 8000.

For browser testing and screenshots, use the synthetic DB: `make demo-db DB=/tmp/fuoco-demo.db`, then the `backend-demo` (:8010) and `frontend-demo` (:5174) launch configs.

## Tests

```bash
make check                    # backend tsc + vitest (workerd + D1), frontend tsc, vitest, lint
cd backend && npx vitest run test/golden.read.test.ts     # one file
```

- `backend/test/snapshots/` holds golden snapshots: every API response, importer, integration, scheduler run and chat/MCP tool, all on the invented demo DB (`test/fixtures/demo.json`, "today" = 2026-11-15).
  - A snapshot diff is a behaviour change. Fix the code; don't edit the snapshot unless the change is intended, and then say so.
- `test/demo.ts` holds the test world: the demo DB, and fakes for every port.
  - `FakeWeb` stands in for HTTP and records outbound calls.
  - `FakeLlm` stands in for the model and records the kwargs it receives.
  - `FakeBinance` stands in for the Binance client.
  - The clock can be moved forward.
  - Network tests use these fakes, never real HTTP.

## Architecture (`backend/src/`)

**Entry points and assembly**
- `app.ts` builds the Hono app.
  - It checks Cloudflare Access on `/api/*`, then builds a `Container` per request.
  - Start-up (`init.ts`: seed defaults once per version, encrypt plaintext secrets, purge old usage events) runs once per isolate.
  - It maps `DomainError` (`errors.ts`) to HTTP and validation errors to FastAPI-style 422 bodies (`validation.ts`, `body.ts`).
- `index.ts` is the Worker entry: `fetch`, plus `scheduled` (the cron every 30 minutes syncs one due integration).
- `local/` is the Node entry: `server.ts` (HTTP + static frontend + 30-minute auto-sync), `mcp.ts` (stdio), `demo.ts` (demo DB) and `runtime.ts`.
- `context.ts` is the composition root. `Container` holds the repositories, integrations and sync service. `Ports` are the platform adapters: clock, secrets (Fernet), http, llm, rs256, binanceClient, resources (geodata) and sleep.

**Data**
- `db.ts` wraps D1 (`all`, `first`, `value`, `run`, atomic `batch`, `executeMany` packed into multi-row INSERTs).
- `repositories/` holds all SQL. Services and routes never write SQL.
- The schema is `migrations/*.sql`. Wrangler applies it on D1, and `LocalD1.migrate` applies it locally. For a schema change, add a new numbered migration file.

**Logic**
- `services/`: business logic (`analytics`, `assistant`, `budgets`, `sync`, `usage`, `movements/*`).
- `routes/`: thin: validate, call a service or repository, serialise.
- `integrations/`: Enable Banking (BBVA, Revolut), IB Flex, Binance (signed REST), MSFT valuations. They implement `Integration` (`id`, `name`, `isConfigured()`, `sync()`), make HTTP calls through `c.http` and raise `IntegrationError`.
- `adapters/`: file importers behind `Adapter` (`parse`/`detect` on the uploaded bytes), listed in `registry.ts`. They include a small xlsx reader, a Python-compatible CSV reader and an XML reader.

**Assistant tools**
- `tools/`: handlers in `catalog.ts` (`HANDLERS`).
- Schemas are declared once in `data/toolSchemas.ts` (chat) and `data/mcpTools.ts` (MCP listing).
- `routes/chat.ts` runs the tool loop. `mcp.ts` serves the same handlers over MCP: `POST /api/mcp` on the Worker and the local server, and stdio locally.
- To add a tool: write the handler, then add it to `HANDLERS`, `toolSchemas.ts` and `mcpTools.ts`. The tools golden test then needs its snapshot.

**Python semantics**
- `py.ts` keeps the number and string semantics the API has always had:
  - compensated float `sum`;
  - `round` half-even;
  - float `repr`;
  - `float`/`int` parsing;
  - Unicode `\b` in regexes;
  - `Counter` ordering.
- Use these helpers where the existing code does: the snapshots depend on them.

No pandas-style frames: aggregate in SQL or plain TypeScript.

## Performance (Workers free plan: ~10 ms CPU per request, enforced loosely)

- Keep per-request work small. Push aggregation into SQL, and avoid loading whole tables into the Worker.
- Every D1 statement counts toward the per-request query limit. Batch writes with `executeMany`/`batchMany`, and avoid one query per row.
- The country names are a bundled module (`data/countryNames.ts`). The full geodata (`geodata/`, 2 MB) loads only for reverse geocoding, city search and borders.
- All trips (with travel costs) are cached per isolate and stored in an internal setting, keyed by a SQL fingerprint of the data. Read that cache, don't recompute.

## Key tables

- `accounts`: name, currency, account_type (free-form), active.
- `balances`: one snapshot per (account_id, date); amount_native and amount_base.
- `transactions`: date, value_date, description, reference, amount, amount_base, category, account_id.
  - Re-importing is idempotent (`INSERT OR IGNORE` on account/date/description/amount).
- `categories`: name, color, is_income, is_transfer.
- `keyword_rules`: keyword → category, with priority and match_field.
- `fx_rates`: currency → rate_to_base (> 0).
- `budgets`: per-category monthly caps, or `__total__` for all spending.
  - Expense categories only, linked by name.
  - Rollover carry is derived on read from `start_month`, never stored.
- `app_settings`: key/value (`base_currency`, `llm_model`, `llm_api_key`, credentials).
  - Keys starting with `_` are internal (seed marker, trips cache, home countries) and hidden from `GET /api/settings`.
- `sync_log`: auto-sync history. The last success is the cache marker for "due".
- `movement_segments` / `movement_visits`: Timeline import, tagged offline with country/region/city.
- `movement_days`: the ~100 m place where most of each local day was spent. Spending links to places through it.
- `movement_places`: place labels.
- `movement_homes`: homes over time.
- `trip_flags`: not-my-car ranges.
- `fuel_prices`: monthly national €/l.
- `ui_events`: local usage monitoring. Private like `movement_*`, 180-day retention; see `docs/usage-monitoring.md`.

## Privacy and secrets

**Location history** is as private as the financial data:
- every API response is aggregated;
- chat and MCP tool output strips coordinates (`services/movements/tools.ts`);
- `run_sql` and `get_schema` can't see `app_settings`, `ui_events` or `movement_*` (`tools/finance.ts`);
- error messages never echo coordinates;
- area selections are POSTed;
- no external geocoding.

**Credential settings** (`secrets.ts` `SECRET_SETTINGS`: EB private key, Binance secret, IB token, LLM key):
- They are Fernet-encrypted at rest, with the `FERNET_KEY` Worker secret online and `<database>.key` (0600) locally.
- `GET /api/settings` masks them as `__secret__`, so they're write-only from the browser.
- Writing `__secret__` back means "unchanged".
- To add a credential setting, add it to `SECRET_SETTINGS` and use the frontend's write-only `SecretField` pattern.

**Usage events** never record amounts, names, free text, query strings or coordinates. A new primary action gets a `data-track` id in `data/usageCatalog.ts`; a test checks the frontend against it.

**The repository is public:**
- Account identifiers (D1 database id, Access team domain and AUD) never go in it. `backend/wrangler.toml` is gitignored; copy `wrangler.example.toml`. The team domain and AUD are Worker secrets.
- Never use `ALLOW_UNAUTHENTICATED` outside `wrangler dev`.
- Never commit `.dev.vars`, databases, keys, SQL dumps or Timeline exports.

## Key constraints

- Do NOT add daily forward-fill/resampling to balance data: it causes stepped lines in charts.
- Non-base-currency accounts store both the native and the base-currency amount. FX rates are maintained by hand.
- `withdrawal_rate_pct` in the goal calculator must be > 0.

## Git hooks

`make install-hooks` enables the hooks in `.githooks/`:
- The pre-commit hook scans staged changes with gitleaks and rejects databases, credentials and local audit evidence.
- The pre-push hook scans every outgoing commit.
- Both block when gitleaks is missing.

To scan by hand: `gitleaks git --no-banner --redact .`

Use synthetic data in tests, screenshots and docs, and review staged content before every push.
