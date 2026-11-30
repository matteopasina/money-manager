# Cloudflare Python Workers and D1: status

> **Historical.** This describes the Python backend, which was replaced by the TypeScript backend in `backend/` and removed on 2026-11-30 (see `docs/refactor/typescript-port.md`). Paths and commands below no longer exist.

The backend now builds and runs as a Cloudflare Python Worker on D1. The
deploy steps are in [../cloudflare-deploy.md](../cloudflare-deploy.md). This
page records what the spike found, what was built, and what is left. All
checks were done on 2026-11-28 with wrangler 4.169.0, workerd 2026-11-27 and
Python 3.14 in Pyodide.

## Spike answers (first written as open questions)

| Question | Answer, from a local Worker in `wrangler dev` |
|---|---|
| Can sync code call D1? | Yes. `pyodide.ffi.run_sync(promise)` works from sync FastAPI routes, so the repositories stay synchronous. No async pass was needed |
| D1 result shapes | `raw({columnNames: true})` returns Python lists, column names first. `run().meta.changes` and `.last_row_id` are available. `batch()` takes a Python list. Errors arrive as `JsException` with `D1_ERROR: <sqlite message>: SQLITE_<CODE>` |
| Packages | fastapi, pydantic, cryptography, pyjwt, openpyxl, python-dateutil and httpx import. litellm and python-binance push the bundle to 83 MB, over the 64 MiB limit, so they are behind ports. Without them the bundle is 21 MB |
| Outbound HTTP | httpx and urllib time out, because there are no sockets. `run_sync(js.fetch(...))` works |
| Cron | `async def scheduled(self, controller, env, ctx)` on the entry class |
| Data files | Readable from the bundle once a wrangler `[[rules]]` entry includes them (`*.gz`, `*.geojson`) |
| Threads | `threading.Lock`/`RLock` work single-threaded. `Thread.start` is never called on Workers |

## What was built

| Piece | Where |
|---|---|
| D1 adapter. Repositories unchanged; named params become `?N`; bulk INSERTs packed under the 100-parameter limit; sqlite3 error types; read-only guard | `backend/cloudflare/d1.py` |
| Whole suite through the D1 adapter over a fake binding with the observed shapes | `make test-d1`, `backend/tests/fake_d1.py` |
| `HttpClient` on `fetch` | `backend/cloudflare/fetch.py` |
| `LlmClient` port; LiteLLM locally, OpenAI-compatible HTTP on Workers | `ports.py`, `infra.py`, `backend/cloudflare/llm.py` |
| `BinanceClient` port; python-binance locally, signed REST on Workers | `ports.py`, `infra.py`, `backend/cloudflare/binance_rest.py` |
| Secrets from the `FERNET_KEY` Worker secret | `FernetSecretStore.from_key` |
| Cron Trigger instead of the sync thread; time zone from `TIMEZONE` | `backend/cloudflare/worker.py` |
| Cloudflare Access check. Fails closed | `backend/cloudflare/access.py` |
| Shared app factory | `backend/app.py` (used by `main.py` and `worker.py`) |
| Adapters read bytes, so imports need no writable disk | `backend/adapters/base.py` |
| wrangler project, migrations, build and export scripts | `cloudflare/`, `scripts/build_worker.py`, `scripts/export_d1.py` |

## Deployed (2026-11-28)

Live on the account's workers.dev subdomain, behind Cloudflare Access: one
self-hosted application, only the owner's email, Cloudflare-account login,
30-day sessions. The D1 database `fuoco` was created and migrated,
`FERNET_KEY` and `ACCESS_AUD` are set as secrets, and the cron runs every 30
minutes. Checked: unauthenticated requests redirect to the Access login, and
after signing in the app loads on the empty database.

## Running on the free plan (2026-11-29)

Measured with `wrangler tail` on the live Worker with the real data:

- The free plan does not cut every request at 10 ms. Requests up to ~800 ms
  of CPU passed, but some above ~300 ms were killed (503), so heavy requests
  fail unpredictably. Python Workers cost 30–150 ms of CPU even for trivial
  requests (FastAPI plus D1 result conversion), so 10 ms is out of reach in
  Python. Only a TypeScript/JavaScript Worker would get there.
- Fixes deployed:
  - Trips and highlights read movement data once for all trips: 137 → 7 queries.
  - Enable Banking tokens are signed with WebCrypto: RSA through `cryptography`
    in WebAssembly cost 1–2 s per token.
  - Defaults are seeded once per version, not on every cold start.
  - Sync now and the cron job sync one integration per request.
  - The Worker's fetch sends urllib's default User-Agent; IB's Flex service
    answered 403 without one.
  - The cron handler reads `self.env`; its `env` argument lacked the secrets.
- All four integrations (IB, Revolut, BBVA, Microsoft) sync on Cloudflare.

## What is left

Data imported, Enable Banking redirect URL added, all integrations syncing.
Open choice: stay on the free plan with occasional 503s on heavy pages, move
to Workers Paid, or port the backend to TypeScript.

## Known limits (not fixed, by design or by platform)

- **Free plan.** It does not fit: 10 ms of CPU and 50 queries per request.
  Measured peaks: about 140 D1 queries for the trips and highlights endpoints,
  and 100–400 ms of CPU for the review and the movement aggregations. Use
  Workers Paid.
- **No multi-statement transactions on D1.** Bulk writes are atomic batches.
  Multi-step writes, such as a category rename that also updates
  transactions, rules and budgets, are separate statements.
  `TimelineWriter.replace_days` deletes and rewrites `movement_days` in two
  steps. Everything stays idempotent, so a failed step can be re-run.
- **Very large Timeline imports** exceed one request's query budget. Import
  them locally and move the data with `scripts/export_d1.py`.
- **LLM providers** on Workers: openai, anthropic, gemini, mistral, groq,
  deepseek, openrouter, xai, with an API key from Settings.
- **Number types.** A whole-number REAL comes back as an int (JS numbers).
  JSON values are the same for the frontend.
- **`monthly_review.category_changes`** picks which tied categories make the
  top 5 from a set. That order can differ between processes, on either
  platform. This existed before (Phase 1).
