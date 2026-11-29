# CLAUDE.md

This file provides guidance to Claude Code when working with code in this repository.

## Running the app

```bash
# Start both backend and frontend with one command
make dev
```

This runs:
- **Backend** (FastAPI on :8000): `.venv/bin/uvicorn backend.main:app --reload --reload-dir backend`
- **Frontend** (Vite on :5173): `cd frontend && npm install && npm run dev`

```bash
# Or run separately:

# Backend
source .venv/bin/activate
# --reload-dir backend limits the file watcher to backend/ only (~20 files vs 9500+ in the full project)
uvicorn backend.main:app --reload --reload-dir backend

# Frontend — npm install is safe to re-run; skips if already up to date
cd frontend && npm install && npm run dev

# Production build (outputs to backend/static/dist/, served by FastAPI)
cd frontend && npm run build

# Docker — mount the .key file too: secret settings are encrypted at rest and
# unreadable without it (auto-created next to the DB on first run)
docker build -t money-manager .
docker run -p 8000:8000 -v $(pwd)/finances.db:/app/finances.db -v $(pwd)/finances.db.key:/app/finances.db.key money-manager
```

## Running tests

```bash
# Dev tools (pytest, coverage, freezegun, ruff, mypy, vulture)
.venv/bin/pip install -r requirements-dev.txt

# Everything the backend must pass: ruff + mypy + pytest with the coverage floor (95%) + the same suite on D1
make check

# Backend (pytest) — run from repo root
source .venv/bin/activate
pytest backend/tests/ -v

# Single backend test file / test
pytest backend/tests/test_write_tools.py -v
pytest backend/tests/test_write_tools.py::test_create_category -v

# Golden snapshots (backend/tests/snapshots/) pin every API route, tool, importer
# and integration. A diff there is a behaviour change: fix the code, don't regenerate.
# test_zz_route_coverage.py fails if a new /api route has no golden test.

# Frontend (vitest)
cd frontend && npm test

# Frontend lint / typecheck
cd frontend && npm run lint
cd frontend && npx tsc -b
```

## Architecture

**Backend**: FastAPI app at `backend/main.py`, layered so routers stay thin:

- `backend/container.py` — the composition root. `Container(Settings.from_env())` (DB path from `DB_PATH`, default `finances.db`) builds the `Database`, every repository, the integrations and the sync service, once at startup (`app.state.container`). Routes get it with `c: Ctr` (`routers/deps.py`); tests point it at a temp DB through the `tmp_db`/`demo_db` fixtures, never by patching globals.
- `backend/ports.py` + `backend/infra.py` — small `Protocol` interfaces to the platform and their local adapters: `Clock` (use `c.clock`, never `datetime.now()`/`date.today()`), `SecretStore` (Fernet), `HttpClient` (httpx/urllib), `SyncScheduler` (a thread), `ResourceLoader` (`geodata/`). They are the seams for the planned Cloudflare Workers + D1 move (`docs/refactor/next-cloudflare.md`).
- `backend/db/` — **all SQL lives here.** `connection.py` (`Database.connect/connect_readonly/batch`), `schema.py`, `migrations.py` (versioned via `PRAGMA user_version`; append `(n, sql)` to `MIGRATIONS` for a schema change), `seed.py`, and `repositories/` (accounts, balances, transactions, categories+rules, budgets, settings+FX+sync log, movements, usage). Routers and services never open a connection; bulk writes use `executemany`/`batch()`.
- `backend/services/` — business logic: `analytics` (CAGR, forecast, FIRE), `assistant` (insights, cleanup, review), `budgets`, `sync` (`SyncService`), `usage`, and `movements/` (one module per feature).
- `backend/integrations/` — bank/broker connections behind one `Integration` protocol (`integrations/base.py`): `enable_banking` (Revolut and BBVA as two configured `Bank`s), `binance`, `ib_flex`, `msft`.
- `backend/tools/` — the assistant tools (see below). `backend/errors.py` — `DomainError` subclasses (`InvalidInput` 400, `NotFound` 404, `Conflict` 409, `NotEnoughData` 422, `IntegrationError`), mapped to HTTP by one handler in `main.py`; raise these from services instead of `HTTPException`.
- `backend/routers/` — one per resource (`accounts`, `balances`, `transactions`, `categories`, `budgets`, `import_`, `sync`, `enable_banking` (a factory that makes the `/api/bbva` and `/api/revolut` routers), `binance`, `ib`, `stock_positions`, `settings`, `chat`, `assistant`, `analytics`, `movements`, `usage`): validate, call a repository/service, serialise.

No pandas/numpy: aggregate in SQL or plain Python.

**Frontend**: React 19 + TypeScript + Vite at `frontend/`. API client at `frontend/src/api/client.ts`. Pages in `frontend/src/pages/`. Shared UI components in `frontend/src/components/` (including `LoadingSpinner` and `Alert`). Theme (light/dark) is driven by `frontend/src/theme.ts` + `useTheme.ts`/`ThemeContext.tsx`, not raw CSS media queries.

**Single-process deployment**: `npm run build` outputs to `backend/static/dist/`; FastAPI serves it as static files. One Docker container.

**Assistant tools are declared once**: `backend/tools/catalog.py` lists every tool as a `Tool(name, description, handler, params)` (`tools/registry.py`). The registry generates both the LiteLLM schemas for the in-app chat (`routers/chat.py`) and the MCP functions (`backend/mcp_server.py`), so both surfaces always offer the same tools. Handlers take `(c: Container, inputs: dict)` and return a dict; JSON happens at the edge. Read-only handlers live in `tools/finance.py` (net worth, spending, cash flow, schema, `run_sql`), guarded mutations in `tools/writes.py` (categories, keyword rules, budgets, recategorisation), movement summaries in `services/movements/tools.py` (coordinates stripped). **To add a tool**: write the handler, add one `Tool(...)` entry to `TOOLS`; the golden tool test then needs a snapshot for it. `services/assistant.py` backs the proactive insights in `routers/assistant.py` (surfaced in `FinancialHelper.tsx`), separate from the tool-calling path.

**To add an integration**: implement the `Integration` protocol (`id`, `name`, `is_configured()`, `sync() -> str`) in `backend/integrations/`, using `c.http` for network calls and `c.clock` for time and raising `IntegrationError`; build it in `Container.__init__` and add it to the `SyncService([...])` list there (that list is the auto-sync order); add a thin router for its connect/status endpoints. Another Enable Banking bank is just a new `Bank(...)` in `integrations/enable_banking.py` plus an entry in `routers/enable_banking.routers`. Network tests use the `fake_web` fixture (`conftest.py`), never real HTTP.

## Cloudflare (TypeScript Worker + D1)

`worker-ts/` is the backend ported to TypeScript (Hono + D1), at parity with the
Python backend: every golden snapshot passes against it (`make ts-test`), and it
is about 4× faster per request. Plan, results, differences and cutover:
`docs/refactor/typescript-port.md`.
- A change to backend behaviour must land in both backends, with the snapshot test proving it.
  `src/py.ts` keeps the Python semantics the snapshots depend on (float `sum`, `round`, regex `\b`, 422 bodies).
- Defaults, the usage catalog and the chat tool schemas are generated from Python
  (`scripts/export_ts_seed.py`); `test_ts_generated.py` fails when they are stale.
- `worker-ts/wrangler.toml` and `.dev.vars` are gitignored like the Python Worker's;
  the test fixture (`worker-ts/test/fixtures/`) is generated and gitignored.

## Cloudflare (Python Worker + D1)

The same backend also runs as a Cloudflare Python Worker on D1. Steps:
`docs/cloudflare-deploy.md`. Status and limits: `docs/refactor/next-cloudflare.md`.

- `backend/cloudflare/` holds the Workers adapters: `d1.py`, `fetch.py`, `llm.py` (OpenAI-compatible HTTP instead of LiteLLM), `binance_rest.py` (instead of python-binance), `access.py` (Cloudflare Access check, fails closed) and `worker.py` (builds the Container from the Worker `env`; cron runs `sync.run_all`).
- `backend/app.py` is the FastAPI factory shared by `main.py` (local) and `worker.py`. Put app-wide setup there; local-only startup belongs in `main.py`.
- `cloudflare/` is the wrangler project. `make worker-build` copies `backend/` into `cloudflare/src/backend/` (gitignored; never edit the copy) and regenerates `cloudflare/migrations/0001_init.sql` from `db/schema.py`. A test fails if that file is stale. `make worker-dev` runs it locally. The config is `cloudflare/wrangler.example.toml`; `make worker-build` copies it to `cloudflare/wrangler.toml` (gitignored), which holds the real D1 `database_id`. Account identifiers (database id, Access team domain and AUD) never go in the repo, which is public: the team domain and AUD are Worker secrets.
- Code must keep working on D1:
  - no SQL outside repositories;
  - no `open()` or temp files (use `ResourceLoader` or bytes);
  - no threads, no direct httpx/urllib (use `c.http`);
  - no direct litellm or python-binance (use `c.llm`, `c.binance_client`).
- `make test-d1` runs the whole suite through the D1 adapter, and `make check` includes it.
- Never use `ALLOW_UNAUTHENTICATED` outside `wrangler dev`, and keep `cloudflare/.dev.vars` and SQL dumps out of git (gitignored).

## Key tables

- `accounts` — name, currency, account_type (free-form), active flag
- `balances` — (account_id, date) unique; amount_native + amount_base (in base currency)
- `transactions` — date, description, amount, category, account_id
- `categories` — name, color, is_income, is_transfer
- `keyword_rules` — keyword → category mapping with priority and match_field
- `fx_rates` — currency → rate_to_base (how many base-currency units per 1 foreign unit)
- `app_settings` — key/value store (base_currency defaults to EUR, llm_model, llm_api_key)
- `sync_log` — auto-sync history + cache; `SyncService` (`backend/services/sync.py`, run by `ThreadSyncScheduler`) syncs each configured integration on startup and every `auto_sync_interval_hours`, skipping any with a success newer than the interval
- `movement_segments` / `movement_visits` — Google Timeline import (activities with type/distance/start-end coords; visits with semantic type), each tagged offline with country/region/city
- `movement_days` — derived on import: the ~100 m place where most of each local day was spent; spending is linked to places through it (per day, not per shop)
- `trip_flags` — date ranges whose car km aren't the user's own car (rental, taxi); `movement_places` — user labels (Casa, Ufficio…) on places rounded to 3 decimals; `fuel_prices` — monthly national €/l (seeded from `fuel_prices_seed.py`, user-editable)
- `ui_events` — local usage monitoring (page views, tracked actions, forms, error kinds, viewport/theme); private like `movement_*`, 180-day retention — see `docs/usage-monitoring.md`
- `budgets` — per-category monthly spending caps (expense categories only, linked by name); optional rollover carry is derived on read from `start_month`, never stored

## Usage data and UX reviews

The app records how it is used, locally (`backend/services/usage.py`, `ui_events`, `frontend/src/usage/`). Start every UX review from the aggregated summary instead of guessing:

```bash
.venv/bin/python scripts/usage_report.py   # writes usage-reports/usage-summary-YYYY-MM-DD.md (gitignored)
```

It is also downloadable from Impostazioni → Utilizzo (`GET /api/usage/summary.md`). Previous reviews live in `docs/ux-review/`. Never record amounts, names, free text, query strings or coordinates; new primary actions get a `data-track` id registered in `services/usage.ACTIONS` (the backend test checks this). For screenshots and browser testing use a synthetic DB: `DB_PATH=/tmp/fuoco-demo.db .venv/bin/python scripts/seed_demo_db.py`, then run a backend on that DB_PATH (e.g. port 8010) and the `frontend-demo` launch config.

## Adapters

Drop a `.py` file in `backend/adapters/` implementing `BaseAdapter` (see `backend/adapters/base.py`). It auto-discovers on startup and appears in the Import UI. Each adapter declares `NAME`, `FILE_TYPES`, and `IMPORTS` (typed as `Literal["transactions", "balances"]`). `parse()`/`detect()` receive a `Source`: the uploaded bytes (from `/api/import`) or a path (tests); read it with the `read_bytes`/`text`/`binary` helpers in `base.py`, never `open()`, and take time from `self.clock`. Built-in adapters: `bbva.py`, `binance.py`, `interactive_brokers.py`, `snapshot_csv.py`.

## Spostamenti (movements)

`/movements` is a MapLibre globe (`frontend/src/pages/movements/`). `backend/services/movements/importer.py` streams the Timeline JSON (only `semanticSegments`; `timelinePath`/`rawSignals` are discarded) and writes it in one transaction (`MovementRepository.importing()`), `backend/geo.py` reverse-geocodes offline from `backend/geodata/` (Natural Earth countries + GeoNames cities15000, read through the `ResourceLoader` port; falls back to a coordinate grid), and `backend/services/movements/` holds the aggregation by feature (`core`, `map`, `places`, `flags`, `fuel`, `homes`, `travel`, and `tools` for the chat/MCP summaries). Their SQL is in `db/repositories/movements.py`; raw rows never leave the services unaggregated.

Location history is as private as the financial data:
- every API response is aggregated; the chat/MCP tools strip coordinates, and `run_sql`/`get_schema` can't see the raw `movement_*` tables (their output goes to the LLM provider)
- `/api/movements` query strings are redacted from the uvicorn access log; error messages never echo coordinates; area selections are POSTed
- no external geocoding; the OSM raster background is optional ("Senza sfondo" uses local borders and makes no external requests)
- Timeline exports are gitignored and blocked by the hooks and `.gitleaks.toml` rules — tests use invented coordinates only

## AI Chat

Configured via app settings (`llm_model`, `llm_api_key`). Uses LiteLLM so any provider works (e.g. `gemini/gemini-2.0-flash`, `gpt-4o`, `claude-3-5-sonnet-20241022`). The chat endpoint is stateless — client sends full message history each request. The API key is read server-side from `app_settings`; it is never sent by the frontend. Tool calling in `chat.py` dispatches through the tool registry described above, including a guarded `run_sql` tool (single `SELECT`/`WITH` only, blocks `app_settings`, `ui_events` and `movement_*` via `tools/finance.SQL_BLOCKED_TABLES`, read-only SQLite connection, 200-row cap).

## MCP server

`backend/mcp_server.py` exposes the same registry tools over MCP (stdio) for external AI assistants, independent of the in-app chat. Run with `make mcp` or `python -m backend.mcp_server`; point an MCP client at that stdio command with `DB_PATH` set if the DB isn't in the cwd. The main app should create/migrate the database first — the MCP process only opens it.

## Key constraints

- `BalanceRepository.upsert` / `TransactionRepository.insert` use `INSERT OR IGNORE ON CONFLICT` — re-importing is safe (idempotent)
- Do NOT add daily forward-fill/resampling to balance data — it causes stepped lines in charts
- Non-base-currency accounts store both native amount and base-currency equivalent; FX rates are manually maintained in `fx_rates`
- FX rates must be `> 0` — the API enforces this with a Pydantic validator
- `withdrawal_rate_pct` in the FIRE calculator must be `> 0` — validated at the API layer
- Credential settings (`backend/security/secrets.SECRET_SETTINGS`: EB private key, Binance secret, IB token, LLM key) are encrypted at rest (Fernet key in `finances.db.key`, 0600) and masked as `__secret__` by `GET /api/settings` — they are write-only from the browser. When adding a new credential setting, add it to `SECRET_SETTINGS` and follow the write-only pattern in `frontend/src/pages/connections/SecretField.tsx` (used by the IB/Binance cards; Revolut/BBVA's Enable Banking private key is a multi-line textarea with the same write-only masking, inlined in `RevolutCard.tsx`/`BbvaCard.tsx`)

## Git hooks

A pre-commit hook scans staged changes for secrets with [gitleaks](https://github.com/gitleaks/gitleaks) (`brew install gitleaks`) before every commit. It's opt-in per clone:

```bash
git config core.hooksPath .githooks
```

The commit and push hooks block publication if `gitleaks` is missing or finds secrets. The commit hook also rejects databases, credentials and local audit evidence. To scan the full history by hand: `gitleaks git --no-banner --redact .`. Never commit personal financial records, even inside tests, screenshots or documentation; use synthetic fixtures and review staged content before every push.
