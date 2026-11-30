# Prompt: refactor the Fuoco backend (behaviour-preserving)

> **Historical.** This describes the Python backend, which was replaced by the TypeScript backend in `backend/` and removed on 2026-11-30 (see `docs/refactor/typescript-port.md`). Paths and commands below no longer exist.

Paste everything below the line into a new Claude Code session opened in this repository.

---

Refactor the Python backend in `backend/` so it is smaller, cleaner, faster and ready to run later on Cloudflare Python Workers with D1. The behaviour must stay exactly the same: same HTTP routes, request and response shapes, status codes, chat and MCP tools, import results and privacy guarantees. The frontend must not need any change.

Follow *Refactoring* (Martin Fowler, 2nd ed.):
- Wear one hat at a time: either add tests or restructure, never both in one step.
- Take small steps, and run the suite after each one.
- Commit every green step with the name of the refactoring in the message ("Extract Class: SecretStore out of database.py").
- If a step turns red, undo it rather than debug forward.

Read `CLAUDE.md` first; every rule there still applies.

## Hard constraints

- **Never touch `finances.db`** (the real data). Tests use `tmp_db`. Manual checks use a synthetic database: `DB_PATH=<scratch>/demo.db .venv/bin/python scripts/seed_demo_db.py`, then a backend on port 8010 with that `DB_PATH`. Never use port 8000.
- **No personal data in fixtures, snapshots or commits.** Only synthetic or invented values: accounts named "… Demo", invented coordinates. The gitleaks pre-commit hook must pass. Don't add `gitleaks:allow` or change `.gitleaks.toml`.
- **Keep these green after every commit:**
  - `pytest backend/tests/`
  - `cd frontend && npm test && npm run lint && npx tsc -b`
- **Preserve every privacy rule:**
  - `run_sql` and `get_schema` can't see `app_settings`, `ui_events` or the raw `movement_*` tables.
  - Chat and MCP output never contains coordinates.
  - Secret settings stay encrypted at rest and write-only (masked as `__secret__`).
  - `/api/movements` query strings stay out of the access log.
- **Preserve domain rules:**
  - Imports stay idempotent (`INSERT OR IGNORE` / `ON CONFLICT`).
  - No forward-fill of balances.
  - FX rates and `withdrawal_rate_pct` must be > 0.
  - Budget rollover is derived on read.
- **Commit on a branch** (`backend-refactor`). Ask before pushing.

## Phase 0: measure the starting point

Record these in `docs/refactor/baseline.md`:
- lines of code per module;
- dependency count;
- `pytest` time;
- coverage per module (`coverage run -m pytest`, with coverage installed outside the project venv or as a dev dependency);
- latency of every GET endpoint on a large synthetic DB. Extend `scripts/seed_demo_db.py` with a `--size large` option, for example 50k transactions, 5 years of balances, 20k movement segments. Add `scripts/bench_api.py` to time each endpoint (median of 20 runs).

Coverage today is about 79% overall. The weakest modules:

| Module | Coverage |
|---|---|
| `adapters/snapshot_csv.py` | 17% |
| `adapters/binance.py` | 21% |
| `routers/binance.py` | 22% |
| `adapters/interactive_brokers.py` | 38% |
| `scheduler.py` | 39% |
| `routers/sync.py` | 48% |
| `routers/revolut.py`, `routers/bbva.py`, `routers/ib.py` | 56–58% |
| `routers/balances.py`, `routers/transactions.py`, `routers/categories.py` | about 60% |
| `mcp_server.py`, `routers/chat.py` | 66% |
| `write_tools.py` | 69% |

## Phase 1: pin the behaviour with tests (testing hat only)

Write characterisation tests until every behaviour we keep is pinned. Target 95%+ line coverage, and 100% of routes. Don't change production code in this phase, except to add a seam that's strictly needed for testing, as its own commit.

1. **Golden API snapshots.**
   - Seed the synthetic DB with a fixed seed and freeze "today" (inject a clock, or use `time-machine`/`freezegun`).
   - Call every route: all GETs, plus the POST/PUT/DELETE flows with their follow-up GET.
   - Store the JSON responses as snapshot files under `backend/tests/snapshots/`, and compare exactly. Floats are rounded the same way the API rounds them.
   - This is the contract the refactor must not break.
2. **Chat and MCP tools.** Snapshot every tool's output on the same data, using the tool name and arguments, so both callers are pinned. Include `run_sql` refusals for each blocked table.
3. **Integrations without the network.** Use fake HTTP responses built from invented payloads for:
   - Enable Banking (BBVA and Revolut): connect, exchange-code, link status, sync transactions (including the BBVA date floor), sync balances;
   - Binance;
   - IB Flex (pending, retry and error codes);
   - the stock positions refresh.

   Assert what gets written to the DB and to `sync_log`. Never use real credentials.
4. **Scheduler.** For "due" logic, interval parsing, disabled auto-sync and the per-integration error isolation, assert on `run_all_syncs()` with fakes.
5. **Importers.** Give every adapter (`snapshot_csv`, `binance`, `interactive_brokers`, `bbva`, `american_express`) a small synthetic file. Assert the parsed rows and that re-importing inserts nothing (idempotency).
6. **Privacy regression tests.**
   - No coordinates in any chat or MCP output.
   - No secret value in any `GET /api/settings`.
   - `ui_events` redaction stays as in `test_usage.py`.

Finish the phase with a commit and the updated coverage numbers in `baseline.md`.

## Phase 2: restructure (refactoring hat only)

Problems found in the current code, and the refactoring to apply to each (Fowler catalogue names in bold):

1. **`database.py` is a 976-line god module.** It holds schema, migrations, seeds, Fernet secret crypto, settings, FX and every table's queries. **Extract Class** into a package:
   - `db/schema.py` + `db/migrations.py` (versioned, the same SQL D1 migrations will use later);
   - `db/seed.py`;
   - `security/secrets.py`;
   - one repository per aggregate: accounts, balances, transactions, categories and rules, budgets, settings and FX, sync log, movements, usage.
2. **SQL is spread around.**
   - `get_connection()` is called 36 times in `database.py`, 24 in `movement_tools.py`, and also in `usage_tools`, `write_tools`, `categoriser`, `stock_positions`, `movement_import` and `routers/settings.py`.
   - `routers/categories.py`, `accounts.py` and `budgets.py` import `sqlite3` directly.

   **Move Function** so that all SQL lives in repositories, and routers never see a connection.
3. **Global state and a `sys.path` hack.**
   - `DB_PATH` is a module global that tests monkeypatch.
   - `main.py` and `conftest.py` insert `backend/` into `sys.path`, so imports look like `import database`.

   Fix with **Replace Global with Parameter / dependency inversion**:
   - one `Container`/settings object built at startup;
   - FastAPI `Depends` to hand repositories and services to routes;
   - proper `backend.` package imports.
4. **BBVA and Revolut routers are near copies** (`routers/bbva.py` 187 lines, `routers/revolut.py` 186). **Parameterize Function**: one Enable Banking integration configured per institution (default country, search term, settings prefix, optional transaction date floor), and one router factory.
5. **`_get_account` is duplicated 5 times** (bbva, revolut, ib, binance, import_). **Extract Function** into one dependency.
6. **Integrations have no common interface.** `scheduler.py` hardcodes `_ib_configured`/`_run_ib`, `_binance_*`, `_revolut_*`, `_bbva_*` and `_msft_*`. It calls router functions directly and catches `HTTPException`. **Replace Conditional with Polymorphism**:
   - an `Integration` protocol (`id`, `is_configured()`, `sync() -> SyncResult`) in a service layer;
   - a registry that both the routers and the scheduler use;
   - domain exceptions mapped to HTTP only at the edge.
7. **Business logic sits in routers.**
   - `routers/analytics.py` (408 lines: CAGR, forecast, savings estimate, FIRE);
   - `routers/assistant.py` (fallback insights, AI insights);
   - parts of `routers/budgets.py` and `routers/movements.py`.

   **Move Function** into services; routers just validate, call and serialise.
8. **Chat and MCP declare the same 21 tools twice.** `routers/chat.py` has hand-written JSON schemas; `mcp_server.py` has decorated wrappers. **Combine Functions into Class**: one tool registry, where each tool has a name, a description, a Pydantic parameter model and a handler. The registry generates the LiteLLM tool schemas and the MCP tools. Tools return dicts, and JSON serialisation happens at the edge: today `finance_tools` returns strings that MCP parses again.
9. **Pandas loads whole tables.**
   - `get_transactions_df()` with no filter is used in `finance_tools`, `assistant_tools`, `routers/assistant.py` and `routers/analytics.py`. For example, `get_recent_transactions` loads every transaction to show 20.
   - `get_balances_df()` is loaded again on every request.

   **Replace Loop with Pipeline / push work into SQL**: `WHERE`, `LIMIT`, `GROUP BY` and window functions. Where the result stays identical (the snapshots prove it), drop pandas and numpy entirely. They are the heaviest dependencies, and a liability on Workers (128 MB memory, 1 s startup, CPU-time billing).
10. **Row-by-row writes.** `insert_transactions` and `upsert_balances` run one `execute` per row. Use `executemany` (later D1 `batch()`, which is also D1's only transaction mechanism).
11. **`movement_tools.py` is 1,289 lines.** **Extract Module** by feature: map and groups, selection and routes, trips and travel costs, fuel, homes, place labels, trip flags, and LLM-facing summaries (which keep `_strip_coords`).
12. **Platform details are hard-wired.** Put each behind a small interface (port), so moving to Cloudflare later means swapping adapters, not touching domain code:
    - `Clock`, injected wherever `date.today()`/`datetime.now()` is used;
    - `SecretStore`: a local Fernet key file today, Worker secrets later;
    - `HttpClient`: httpx today, the Workers fetch later;
    - `SyncScheduler`: a thread today, a Cron Trigger later;
    - `ResourceLoader` for `geodata/`: files today, bundled assets or KV later.
13. **Dead code and noise.** Remove unused functions, branches, settings and comments that restate code. Prove each one unused with `vulture` and a grep.
14. **Types and tooling.** Add `ruff` (lint and format) and `mypy` (or pyright) on `backend/`, plus a coverage floor in CI or the Makefile. Fix what they find in separate commits.

Use the `Protocol` classes from `typing` for the interfaces. Keep them small: only the methods callers actually use.

### Decide before coding (ask me)

- **Async.** D1 is reached with `await` from Python Workers. Making the repository interface `async` now costs more work, but it avoids a second pass over every caller later. Recommend one option with its cost, and wait for my answer.
- **Pandas removal.** If one computation would get much longer without pandas, list it and propose keeping a small helper instead.

## Phase 3: verify and report

- Full suites green.
- Golden snapshots unchanged, and no new snapshot files besides the ones Phase 1 added.
- In `docs/refactor/results.md`, compare against the baseline:
  - lines of code (target: backend at least 25% smaller, excluding tests);
  - dependency count;
  - coverage;
  - endpoint latencies;
  - cold-import time of `backend.main`.

  List every refactoring applied, with its commit.
- Check the running app on the synthetic DB (backend on 8010 + the `frontend-demo` launch config). Go through every page, and use the Import, Budgets, Balances and Movements flows. No console or server errors.
- Update `CLAUDE.md` to match the new structure (architecture section, where SQL and services live, how to add an integration or a tool).
- Leave the actual move to D1 and Workers out of this task. List what remains for it in `docs/refactor/next-cloudflare.md`, using the constraints below.

## Known Cloudflare constraints, for designing the seams

Read from the Cloudflare docs on 2026-11-27. Re-check them before the migration.

**Python Workers**
- FastAPI runs through `from workers import asgi`.
- Packages must be pure Python or built for Pyodide.
- Not confirmed: whether litellm, cryptography, pyjwt and openpyxl are available.

**Limits**
- Memory: 128 MB.
- Startup: 1 s.
- CPU per request: 10 ms on the free plan; up to 5 minutes on the paid plan (default 30 s).
- Worker size: 64 MiB uncompressed.

**D1**
- Async, with prepared statements and `batch()` (batches are transactions).
- Queries per invocation: 50 on free, 1000 on paid.
- Max 100 bound parameters per statement.
- Max DB size: 500 MB on free, 10 GB on paid.

**Not confirmed**
- How cron handlers are written in Python.
- How outbound HTTP works from Python (httpx or the JS fetch).
- Whether data files are readable from the bundle.
