# Backend refactor: results (Phase 3)

> **Historical.** This describes the Python backend, which was replaced by the TypeScript backend in `backend/` and removed on 2026-11-30 (see `docs/refactor/typescript-port.md`). Paths and commands below no longer exist.

Measured on 2026-11-27 at commit `c53e752` on branch `backend-refactor`, with the
same machine, Python 3.14.6 and synthetic databases as [baseline.md](baseline.md).

## Summary

| | Baseline (`e27e8cf`) | After (`c53e752`) | Change |
|---|---|---|---|
| Backend lines, tests excluded (`wc -l`) | 8,283 in 43 files | 8,170 in 82 files | −1.4% |
| Backend code lines (no blanks or comments) | 6,705 | 6,549 | −2.3% |
| Direct runtime dependencies | 13 | 11 | −2 (pandas, numpy) |
| Installed runtime distributions | 80 | 77 | −3, about −105 MB on disk |
| Tests | 193 in 2.9 s | 328 in 8.5 s | +135 golden tests |
| Line coverage | 78% | 98% (floor 95% in `make check`) | +20 pt |
| Cold import of `backend.main` | 0.38 s | 0.23 s | −39% |
| Sum of GET medians, large DB | 4,631 ms | 3,377 ms | −27% |

Behaviour:

- All 125 golden snapshots from Phase 1 pass **unchanged**. No snapshot file
  was edited or added after `92572a3`.
- A freshly seeded DB is byte-identical to the Phase 0 seed (fx_rates excluded,
  since they depend on the date). `PRAGMA user_version` is now 1.
- Frontend: 594 vitest tests, lint and `tsc -b` are green, with no frontend
  change.
- `make check` (ruff, mypy, pytest with the coverage floor) is green.

### The 25% size target was not met

The backend is 1.4% smaller, not 25%. The reasons:

- **Tests were not allowed to change behaviour, so no feature was cut.** Most
  of the large files were logic that is still needed. For example,
  `movement_tools.py` and `movement_import.py` (1,572 lines together) became 9
  feature modules plus `MovementRepository` (1,877 lines). Splitting by feature
  added one header, import block and docstring per module.
- **The ports and the composition root are new code**, about 420 lines:
  `ports.py`, `infra.py`, `container.py`, `config.py`, `errors.py`,
  `tools/registry.py`, and the `Integration` protocol. They are the seams the
  Cloudflare move needs.
- **Removing pandas made a few places longer.** The BBVA Excel reader now uses
  openpyxl, the snapshot CSV reader uses `csv`, and the forecast has a
  least-squares helper. Other places got shorter, because the SQL now does the
  `GROUP BY`.
- **Imports, docstrings and type annotations grew** when one 976-line module
  became 14 smaller ones.

The real duplication did go away: two bank routers, five `_get_account`
copies, the 21 tool schemas written twice, four Binance mappers, and the
scheduler's per-integration branches. Getting to −25% would mean deleting
features or changing outputs, and that is outside a behaviour-preserving
refactor.

## Dependencies

`requirements.txt` lost `pandas` (72 MB) and `numpy` (33 MB). They were the
heaviest packages after litellm and a poor fit for Workers (128 MB memory, 1 s
startup). They were also 121 ms of the old cold import.

`requirements-dev.txt` is new. It pins pytest, coverage, freezegun, ruff, mypy
and vulture.

## Endpoint latency

Median of 20 in-process requests per endpoint (`scripts/bench_api.py`), on the
large synthetic DB described in the baseline.

| Endpoint | Before ms | After ms | Δ % |
|---|---|---|---|
| `/api/balances` | 83.9 | 20.8 | −75 |
| `/api/transactions` | 209.0 | 199.3 | −5 |
| `/api/analytics/account-returns` | 114.7 | 73.8 | −36 |
| `/api/analytics/forecast` | 17.1 | 15.4 | −10 |
| `/api/assistant/insights` | 187.6 | 79.1 | −58 |
| `/api/assistant/cleanup` | 533.4 | 145.6 | −73 |
| `/api/assistant/keyword-rule-suggestions` | 534.8 | 145.1 | −73 |
| `/api/assistant/review` | 670.5 | 313.8 | −53 |
| `/api/sync/status` | 4.3 | 2.9 | −33 |
| `/api/movements/highlights` | 372.6 | 404.7 | +9 |
| `/api/movements/trips` | 340.1 | 370.5 | +9 |
| `/api/movements/trips/{start}/{end}` | 339.2 | 372.3 | +10 |
| `/api/movements/trip-flags/suggestions` | 7.6 | 8.6 | +13 |
| `/api/movements/fuel` | 18.4 | 19.3 | +5 |
| `/api/movements/detail`, `map` ×3, `geo/countries`, `arc` | 49–317 | 50–320 | ±1 |
| the other 23 endpoints (all < 11 ms) | — | — | within ±0.2 ms |
| **Sum of medians, 45 endpoints** | **4,631** | **3,377** | **−27** |

The gains come from pushing work into SQL and dropping pandas:

- `flows()` and `dashboard_figures()` return lean, aggregated rows.
- `/api/balances` and `/api/transactions` return plain rows through
  `JSONResponse`, which skips `jsonable_encoder`.

The small movement regressions (+9–13%) have one cause.
`MovementRepository` opens one connection per query, where `movement_tools`
reused a single connection for the whole request. The trip and highlight
endpoints make several queries, so the cost adds up. One way to win this back
is a connection-scoped unit of work. I left it out: D1 has no long-lived
connection, so on Workers the per-query shape is what will run.

## Ports introduced

| Port (`backend/ports.py`) | Local adapter (`backend/infra.py`) | Cloudflare later |
|---|---|---|
| `Clock` (`now`, `local_now`, `today`) | `SystemClock` | same |
| `SecretStore` | `FernetSecretStore` (`security/secrets.py`, key file 0600) | Worker secrets |
| `HttpClient` | `LocalHttpClient` (httpx and urllib; raises `HttpStatusError`/`TransportError`) | Workers `fetch` |
| `SyncScheduler` | `ThreadSyncScheduler` | Cron Trigger |
| `ResourceLoader` | `FileResourceLoader` (`geodata/`) | bundled assets or KV |
| `Database` (`connect`, `connect_readonly`, `batch`) | SQLite (`db/connection.py`) | D1 |

## Every refactoring, with its commit

Phase 0 and 1 (testing hat):

| Commit | Change |
|---|---|
| `e27e8cf` | Add the refactor brief |
| `679c5ca` | `--size large` demo seed and `scripts/bench_api.py` |
| `007c4b6` | Phase 0 baseline |
| `ceb0230` | Golden snapshots of every read endpoint on the frozen demo DB |
| `c0c1035` | Golden snapshots of every write flow, with a no-network HTTP fake |
| `21fe125` | Pin Enable Banking, Binance, IB Flex and the scheduler with network fakes |
| `e7bcf41` | Pin every file importer (preview, confirm, idempotent re-import, detect) |
| `441917a` | Snapshot every chat tool result; MCP must return the same data |
| `92572a3` | Privacy regressions and a check that every route has a golden test |

Phase 2 (refactoring hat). The brief item each commit answers is in brackets.

| Commit | Refactoring |
|---|---|
| `88118d5` | Replace the `sys.path` hack with `backend.*` package imports [3] |
| `1377e94` | **Replace Global with Parameter**: `DB_PATH` becomes a `Database` owned by a `Container` [3] |
| `2ec4197` | **Extract Class**: `database.py` → `db/` (schema, versioned migrations, seed, 9 repositories) and `security/secrets.py`; `executemany` for bulk writes [1, 2, 10] |
| `6c9148d` | **Replace Global with Parameter**: CRUD routers take the Container through `Depends`; no router sees a connection [2, 3] |
| `8366b95` | **Replace Conditional with Polymorphism**: an `Integration` protocol and registry for IB, Binance, Revolut, BBVA and MSFT; **Parameterize Function**: one Enable Banking integration and router factory per bank; **Extract Function**: one `require_account` [4, 5, 6] |
| `bc2aa06` | **Combine Functions into Class**: one tool registry generates the LiteLLM schemas and the MCP tools; tools return dicts [8] |
| `3407cbd` | **Move Function**: analytics into `services/analytics.py`, without pandas or numpy [7, 9] |
| `e2d6f3d` | **Move Function**: finance tools onto SQL and the Container (`tools/finance.py`) [2, 9] |
| `09ee935` | **Move Function**: write tools onto the Container (`tools/writes.py`) [2] |
| `f2651c3` | **Move Function**: budget logic into `services/budgets.py` [7] |
| `e6d4ded` | **Move Function**: assistant logic into `services/assistant.py`, without pandas [7, 9] |
| `3b46313` | Remove pandas and numpy (adapters on openpyxl and `csv`) [9] |
| `1f632a5` | **Extract Module**: `movement_tools.py` split by feature; its SQL moves into `MovementRepository` [2, 11] |
| `058c7fc` | **Move Function**: usage monitoring into `services/usage.py` with a `UsageRepository` [2] |
| `2d9323e` | **Move Function**: Timeline import into `services/movements/importer.py` (`TimelineWriter`, one transaction) [2, 10] |
| `33f0c4f` | Remove the `database.py` facade (it became `tests/dbhelpers.py`, a test shorthand) [13] |
| `de749aa` | Introduce the `ResourceLoader` port for `geodata/` [12] |
| `aa21db6` | **Replace Error Code with Exception**: `DomainError` subclasses, mapped to HTTP by one handler [6] |
| `cb0313a` | **Parameterize Function**: one Binance history mapper instead of four copies [13] |
| `e7c85c1` | Add ruff config and fix its findings [14] |
| `44690ef` | **Rename Method**: repository `list()` → `all()`; mypy clean; `make check` with a coverage floor [14] |
| `32ea29c` | Push work into SQL: dashboard figures and lean flow rows; plain-row responses [9] |
| `c53e752` | Style: wrap a long insight string [14] |

The `Clock`, `SecretStore`, `HttpClient` and `SyncScheduler` ports [12] arrived
with the Container and integrations commits (`1377e94`, `2ec4197`, `8366b95`).

Dead code [13]: `vulture --min-confidence 60` now reports only false
positives:

- FastAPI routes, handlers and Pydantic validators, which are called by the
  framework;
- adapter classes and `detect()`, which are auto-discovered;
- `geo.use_resources`, the Cloudflare seam, which only tests call today;
- response-dict fields.

## Checked by hand on the synthetic DB

Setup: a demo DB from `scripts/seed_demo_db.py` and a backend on port 8011. The
real `finances.db` and port 8000 were never used. The frontend was the Vite dev
server, proxied to that backend.

- **All 16 pages** loaded in the browser with no console errors.
- **Budgets**: created a budget in the UI. Over the API, edited its amount and
  rollover, then deleted it. An amount of 0 is rejected with 422.
- **Balances**: added, edited and deleted a balance.
- **Import**: ran the American Express CSV and BBVA Excel files (invented rows)
  through preview and confirm. A second confirm inserted 0 rows (idempotent).
  An unknown adapter returns 400.
- **Movements**:
  - status, trips and routes respond;
  - trip-flag preview, create, update and delete work; a second delete
    returns 404;
  - fuel and an area selection (POST) respond.

Backend log: 173 × 200, 3 × 201. The only other codes were the deliberate
400, 404 and 422 checks. No tracebacks. `/api/movements` query strings did not
appear in the access log.

## Known trade-offs and leftovers

- One connection per repository query costs the movement endpoints +9–13%
  (see above).
- Fixed after the first report (2026-11-28): adapters now read the uploaded
  bytes (or a path), so `/api/import` no longer writes a temporary file. They
  also get the `Clock` (`BaseAdapter(clock)`), so the Binance portfolio import
  takes its default date from the Clock instead of `datetime.now`. The
  importer snapshots did not change; `test_adapter_sources.py` pins both
  points. Tests: 330.
- Not done:
  - `ruff format` would rewrite 98 files. That churn hides history and
    changes no behaviour, so only `ruff check` runs. Turn the formatter on
    in a separate commit if you want it.
  - The tool registry uses small `Param` specs instead of the Pydantic models
    the brief suggested. The generated LiteLLM and MCP schemas are what the
    snapshots pin, and they are unchanged.
- Repositories are synchronous, as decided before Phase 2. On Cloudflare they
  stay synchronous: D1 is reached through `run_sync` (see below).

## Cloudflare readiness (2026-11-28)

After the refactor, the backend was made deployable as a Cloudflare Python
Worker on D1. [next-cloudflare.md](next-cloudflare.md) has the spike findings
and the limits; [../cloudflare-deploy.md](../cloudflare-deploy.md) has the
steps.

| Commit | Change |
|---|---|
| `b70621e` | Adapters read uploaded bytes and take the Clock; the import temp file is gone |
| `fe91e3a` | `LlmClient` and `BinanceClient` ports (LiteLLM and python-binance stay the local adapters) |
| `0665895` | D1 database adapter; the whole suite runs through it (`make test-d1`) |
| `3486a58` | Worker entry point, Workers adapters (fetch, LLM, Binance REST, secrets, Access, cron), `cloudflare/` wrangler project |
| `0a8b9ed`, `2780597` | Bulk INSERTs packed into multi-row statements under D1's 100-parameter limit |

Checks:

- `make check` now runs the suite twice, on SQLite and through the D1
  adapter. Every golden snapshot passes both ways.
- In `wrangler dev`, on the synthetic DB, compared with the local backend on
  a copy of the same data:
  - **GET endpoints:** 44 of 45 identical. Insights differs only in its
    timestamp.
  - **Imports:** 21 of 21 calls identical (7 adapters × preview, confirm,
    re-import).
  - **Write flows:** 7 of 9 identical. The other two differ only in
    timestamps and whole-number REALs (`60` vs `60.0`).
  - The Binance flow replayed over REST matches the python-binance snapshot.
  - The cron handler runs, and `/api` returns 403 without Cloudflare Access.
- Bundle: 21 MB of the 64 MiB limit.
