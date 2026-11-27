# What remains for Cloudflare Python Workers and D1

The backend refactor ([results.md](results.md)) left the backend ready for
this move but did not make it. This is the work still to do. Platform facts
come from the brief's notes (read 2026-11-27): re-check them before starting.
Every step can be checked against the golden snapshots in
`backend/tests/snapshots/`: the move must not change any of them.

## 1. Confirm the unknowns first (a spike, before any code)

| Question | Why it matters here | Fallback if the answer is no |
|---|---|---|
| Are `litellm`, `cryptography`, `pyjwt[crypto]`, `openpyxl`, `python-binance`, `python-dateutil`, `mcp` available for Pyodide? | Chat (`routers/chat.py`, `services/assistant.py`), secrets at rest, the Enable Banking JWT (RS256), the BBVA Excel import, Binance sync | litellm → call one provider's HTTP API through `HttpClient`; Binance → signed REST calls through `HttpClient`; RS256 → WebCrypto through the JS bridge; the MCP server stays a local stdio process anyway |
| How are cron handlers written in Python Workers? | Auto-sync (`SyncScheduler`) | Trigger `POST /api/sync/run` from an external scheduler |
| How does outbound HTTP work: httpx, or the JS `fetch`? | Every integration goes through `HttpClient` | Write a `FetchHttpClient` adapter (see 4) |
| Can the Worker read data files from its bundle? | `geodata/` (2.2 MB: `countries.geojson`, `cities15000.tsv.gz`) behind `ResourceLoader` | Use KV or R2, or a compact pre-built index |
| Does the bundle fit in 64 MiB, and does startup fit in 1 s? | litellm is about 79 MB installed | Drop litellm (see above); import it lazily inside the chat route |

## 2. Database: SQLite → D1

All SQL is already in `backend/db/repositories/` plus three read-only queries
in `backend/tools/finance.py`. The steps:

1. **Write a `D1Database` adapter.** It implements the same `Database` surface
   (`connect`, `connect_readonly`, `batch`) on the D1 binding: prepared
   statements, with `batch()` as the only transaction. Rows must keep
   `sqlite3.Row`-style access by name, because services read `r["date"]`.
2. **Make the repositories async, and every caller with them.** This was
   deferred on purpose ("keep repositories sync"). It is one mechanical pass:
   - the repositories (`async def`);
   - services, tool handlers (`tools/registry.py` `run_for_chat` and
     `mcp_function`) and routers (FastAPI accepts `async def` as-is);
   - `SyncService`.

   The chat loop moves to `litellm.acompletion`, or its replacement. Tests
   that call domain functions directly need `asyncio.run` or `pytest-asyncio`.
   Before writing this, check whether Pyodide's `run_sync` allows a sync
   facade over D1. That would remove most of this step.
3. **Replace multi-statement transactions with `batch()`.** These places rely
   on one SQLite connection holding a transaction today:
   - `MovementRepository.importing()` / `TimelineWriter`: the whole Timeline
     import must be all-or-nothing. It also *reads* inside the transaction
     (`segment_geometry`, `visit_spans`), so it needs restructuring: read
     first, compute, then send one `batch()` of writes. Re-imports are already
     idempotent through `INSERT OR IGNORE` on natural keys.
   - `TransactionRepository.insert` and `BalanceRepository.upsert`: these use
     `executemany` today. They become one `batch()` of prepared statements, and
     the inserted/skipped counts come from each statement's `meta.changes`.
   - `CategoryRepository` (rule seeding, `set_categories`), `db/seed.py`.
   - These already go through `Database.batch()` and only need the adapter:
     `msft.py` (balances and settings together), `UsageRepository.record`
     (insert and purge), `SettingsRepository.set`.
   - `MovementRepository.set_place_label` writes and then reads the id. On D1,
     use `RETURNING id`.
4. **Respect the limit of 100 bound parameters per statement.**
   - IN lists built from user data: `transactions.py` `_placeholders()`
     (excluded or selected categories), `tools/finance.py` `_non_transfer()`,
     and `movements.py` `segments(modes=…)`. Category lists are small today;
     cap them or chunk them.
   - Multi-row inserts must stay one row per statement inside `batch()`, not
     one huge `VALUES` list.
5. **Respect the queries-per-invocation limit (50 free, 1000 paid).**
   - Requests that issue many queries: `/api/assistant/review`, movement
     trips and highlights, `/api/analytics/account-returns`, and dashboard
     insights. Each `MovementRepository` call is one query, and so is each
     `app_settings.get` / `base_currency()`.
   - Fix: read `app_settings` once per request (it is a small table), and
     group the reads behind the movement endpoints.
   - A Timeline import of thousands of segments is one `batch()` per chunk.
     Check how many statements one batch may hold.
6. **Turn migrations into SQL files.** `db/migrations.py` has
   `MIGRATIONS = [(1, SCHEMA)]` and tracks the version in
   `PRAGMA user_version`.
   - Export migration 1 as `migrations/0001_init.sql` for `wrangler d1
     migrations` and drop the `user_version` bookkeeping.
   - `upgrade_legacy()` and `encrypt_plaintext_secrets()` are for local
     databases from older versions, so leave them out of D1.
   - `get_schema` reads `sqlite_master`. Check that D1 exposes it, and keep
     the `SQL_BLOCKED_TABLES` filter.
7. **Keep `run_sql` read-only.** It uses `connect_readonly()`, a SQLite
   `mode=ro` URI. D1 has no read-only connection, so keep the current
   SELECT/WITH and single-statement checks, and also reject statements whose
   result has `meta.changes > 0`. Better: run it against a read replica or a
   separate binding with read-only rights. The table block list
   (`app_settings`, `ui_events`, `movement_*`) stays.
8. **Data size.** Keep an eye on D1's limit (500 MB free, 10 GB paid). Movement
   segments are the largest table.

## 3. Platform adapters (ports already in `backend/ports.py`)

| Port | Today | Workers adapter to write |
|---|---|---|
| `Clock` | `SystemClock` | same code. Workers run in UTC, so `local_now()` and `today()` need an explicit time zone (a setting) instead of the host's local time |
| `SecretStore` | `FernetSecretStore` with a key file (`finances.db.key`) | key from a Worker secret (`env.SECRET_KEY`) with the same Fernet format, so existing ciphertexts stay readable; or keep credentials as Worker secrets entirely. Secret settings stay write-only (`__secret__`) |
| `HttpClient` | `LocalHttpClient` (httpx and urllib) | `FetchHttpClient` on the JS `fetch`, mapping errors to `HttpStatusError` / `TransportError` |
| `SyncScheduler` | `ThreadSyncScheduler` (a thread with a timer) | a Cron Trigger handler that calls `SyncService.run_all()`; `start()` / `stop()` become no-ops |
| `ResourceLoader` | `FileResourceLoader` on `geodata/` | bundle, KV or R2 (see 1), injected through `geo.use_resources()` |

More platform work:

- **Threads and locks.**
  - `SyncService` uses a `threading.Lock` so a manual "Sync now" cannot overlap
    the timer. On Workers, use a row in D1 as the lock (a compare-and-set on
    `sync_log` or `app_settings`), because invocations do not share memory.
  - `integrations/msft.py` has a module-level `RLock` and an in-memory cache.
    Move the cache to D1 or KV, or drop it.
- **Retries with `time.sleep`.**
  - `enable_banking.py` sleeps 0.5–1 s between retries. `ib_flex.py` sleeps
    2–4 s while it polls for the Flex report.
  - On Workers these must become `await asyncio.sleep`, or a retry on the next
    invocation. The IB Flex flow, which requests a report and then polls for
    it, fits better as two steps across cron ticks.
  - Check the 30 s default CPU/wall budget; sleeping counts toward wall time.
- **Temporary files on import.** `routers/import_.py` writes the upload to
  `tempfile.NamedTemporaryFile`, because `BaseAdapter.parse(filepath, …)`
  takes a path.
  - Workers have no writable disk, so change the adapter interface to take
    bytes or a file-like object (`io.BytesIO`). openpyxl and `csv` accept both.
  - `detect()` and the auto-discovery in `adapters/__init__.py` (it scans the
    directory with `pkgutil.iter_modules`) need the same treatment: use a static list of
    adapters.
- **Timeline import size.** Google Timeline exports can be tens of MB, and the
  limits are 128 MB of memory and a capped request body. The importer streams
  JSON today. On Workers:
  - upload to R2 first and process from there;
  - or have the browser pre-filter `semanticSegments` before upload.
- **Logging.** The access-log filter in `main.py` keeps `/api/movements` query
  strings out of the uvicorn access log. Workers logs (`wrangler tail`, Logpush)
  record URLs too, so area selections must stay POST bodies (they are today).
  Also confirm no other movement data travels in query strings: `routes` and
  `detail` use them for dates and keys.
- **Static frontend.** FastAPI serves `backend/static/dist/` today. On
  Cloudflare, serve it as Workers static assets and keep the SPA fallback.
- **The MCP server** (`backend/mcp_server.py`) is a local stdio process. Keep
  it local, pointed at the D1 HTTP API, or expose it as a remote MCP endpoint
  on the Worker. Both still use `tools/registry.py`.

## 4. Limits to design around

| Limit | Where it bites |
|---|---|
| 128 MB memory | Timeline import, `/api/transactions` without filters (returns every row: about 50k on the large demo DB), geodata loaded in memory (`geo.py`) |
| 1 s startup | litellm import (lazy-load it), geodata parse (lazy-load it, as today) |
| CPU 10 ms free / 30 s default paid | review, cleanup, keyword suggestions (145–315 ms on the large DB) and the movement aggregations (200–400 ms) need the paid plan |
| 64 MiB bundle | litellm and its dependencies |
| 100 bound parameters, 50/1000 queries per invocation | see 2.4 and 2.5 |

## 5. Suggested order

1. Spike for the unknowns (section 1).
2. Change the adapters to take bytes instead of a path (still local, and
   testable now).
3. Async pass over repositories and callers on SQLite (`aiosqlite` or
   `to_thread`), with the snapshots green.
4. `D1Database` adapter plus SQL migration files; run the golden suite against
   a local D1 (`wrangler dev`/Miniflare).
5. Workers adapters: `FetchHttpClient`, Worker-secret `SecretStore`, cron
   `SyncScheduler`, `ResourceLoader`.
6. Deploy behind Cloudflare Access (the app has no login of its own), import a
   synthetic DB, and run the same manual checks as in `results.md`.
