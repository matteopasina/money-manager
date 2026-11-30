# Backend refactor — baseline (Phase 0)

> **Historical.** This describes the Python backend, which was replaced by the TypeScript backend in `backend/` and removed on 2026-11-30 (see `docs/refactor/typescript-port.md`). Paths and commands below no longer exist.

Measured on 2026-11-27 at commit `e27e8cf` (before any production change), on
macOS, Python 3.14.6, in a fresh worktree venv. All data synthetic.

## Size

Lines per module (`wc -l`, tests excluded). **Backend total: 8,283 lines** in
43 files; tests: 2,562 lines in 17 files.

| Module | Lines |
|---|---|
| `movement_tools.py` | 1289 |
| `database.py` | 976 |
| `routers/analytics.py` | 408 |
| `usage_tools.py` | 362 |
| `assistant_tools.py` | 319 |
| `routers/chat.py` | 296 |
| `routers/movements.py` | 286 |
| `movement_import.py` | 283 |
| `write_tools.py` | 261 |
| `scheduler.py` | 219 |
| `finance_tools.py` | 219 |
| `routers/budgets.py` | 217 |
| `routers/assistant.py` | 197 |
| `routers/bbva.py` | 187 |
| `adapters/binance.py` | 187 |
| `routers/revolut.py` | 186 |
| `geo.py` | 184 |
| `adapters/interactive_brokers.py` | 174 |
| `mcp_server.py` | 172 |
| `routers/ib.py` | 162 |
| `adapters/bbva.py` | 143 |
| `routers/binance.py` | 138 |
| `adapters/snapshot_csv.py` | 138 |
| `enablebanking.py` | 127 |
| `routers/categories.py` | 122 |
| `routers/import_.py` | 107 |
| `domain.py` | 95 |
| `stock_positions.py` | 89 |
| `routers/accounts.py` | 89 |
| `adapters/american_express.py` | 88 |
| `main.py` | 85 |
| `categoriser.py` | 72 |
| `routers/sync.py` | 62 |
| `routers/balances.py` | 51 |
| `routers/transactions.py` | 43 |
| `routers/stock_positions.py` | 39 |
| `fuel_prices_seed.py` | 39 |
| `adapters/__init__.py` | 39 |
| `routers/usage.py` | 37 |
| `routers/settings.py` | 36 |
| `budget_math.py` | 32 |
| `adapters/base.py` | 28 |
| `routers/__init__.py` | 0 |

## Dependencies

- `requirements.txt`: **13 direct** runtime dependencies, **80 installed
  distributions** including transitive ones.
- Heaviest: `litellm` (79 MB), `pandas` (72 MB), `numpy` (33 MB) on disk.
- Cold import of `backend.main`: **0.38 s** (`python -c "import backend.main"`,
  median of 5). `-X importtime`: `pandas` alone is 121 ms of it, pulled in at
  import time by `adapters/` (via `routers/import_`).

## Tests

- `pytest backend/tests/`: **193 tests, 2.9 s** (median of 3; 3.5 s wall).
- Frontend: `npm test`, `npm run lint`, `npx tsc -b` all green.

## Coverage

`coverage run --source=backend --omit='backend/tests/*' -m pytest backend/tests`:
**78% line coverage overall** (4,500 statements, 968 missed).

| Module | Statements | Cover |
|---|---|---|
| `adapters/snapshot_csv.py` | 77 | 17% |
| `adapters/binance.py` | 119 | 21% |
| `routers/binance.py` | 83 | 22% |
| `adapters/interactive_brokers.py` | 106 | 38% |
| `scheduler.py` | 114 | 39% |
| `routers/sync.py` | 33 | 48% |
| `routers/revolut.py` | 96 | 56% |
| `routers/bbva.py` | 99 | 58% |
| `routers/ib.py` | 106 | 58% |
| `routers/balances.py` | 30 | 60% |
| `routers/transactions.py` | 28 | 61% |
| `routers/categories.py` | 74 | 62% |
| `mcp_server.py` | 76 | 66% |
| `routers/chat.py` | 56 | 66% |
| `write_tools.py` | 137 | 69% |
| `routers/settings.py` | 16 | 75% |
| `enablebanking.py` | 78 | 76% |
| `routers/movements.py` | 170 | 77% |
| `stock_positions.py` | 66 | 77% |
| `database.py` | 325 | 78% |
| `main.py` | 55 | 84% |
| `finance_tools.py` | 144 | 85% |
| `routers/import_.py` | 56 | 86% |
| `adapters/__init__.py` | 23 | 87% |
| `adapters/base.py` | 8 | 88% |
| `assistant_tools.py` | 145 | 88% |
| `adapters/bbva.py` | 84 | 90% |
| `routers/assistant.py` | 106 | 91% |
| `movement_import.py` | 198 | 91% |
| `geo.py` | 131 | 93% |
| `routers/analytics.py` | 213 | 93% |
| `adapters/american_express.py` | 67 | 94% |
| `movement_tools.py` | 860 | 95% |
| `usage_tools.py` | 185 | 96% |
| `routers/accounts.py` | 56 | 96% |
| `routers/budgets.py` | 112 | 96% |
| `budget_math.py` | 23 | 100% |
| `categoriser.py` | 31 | 100% |
| `domain.py` | 64 | 100% |
| `fuel_prices_seed.py` | 1 | 100% |
| `routers/__init__.py` | 0 | 100% |
| `routers/stock_positions.py` | 29 | 100% |
| `routers/usage.py` | 20 | 100% |

## Endpoint latency

Every GET endpoint, median of 20 in-process requests (`scripts/bench_api.py`),
on the large synthetic DB:

```
DEMO_TODAY=2026-11-15 DB_PATH=<scratch>/large.db .venv/bin/python scripts/seed_demo_db.py --size large
DB_PATH=<scratch>/large.db .venv/bin/python scripts/bench_api.py --runs 20
```

Large DB: 50,487 transactions, 10,950 balances (5 years daily × 6 accounts
plus the monthly demo snapshots), 20,185 movement segments, 1,975 visits.

| Endpoint | Median ms |
|---|---|
| `` | 1.0 |
| `` | 1.0 |
| `` | 0.9 |
| `` | 83.9 |
| `` | 209.0 |
| `` | 5.3 |
| `` | 5.1 |
| `` | 1.0 |
| `` | 1.0 |
| `` | 0.8 |
| `` | 0.9 |
| `` | 114.7 |
| `` | 17.1 |
| `` | 187.6 |
| `` | 533.4 |
| `` | 534.8 |
| `` | 9.9 |
| `` | 670.5 |
| `` | 1.0 |
| `` | 1.0 |
| `` | 4.3 |
| `` | 10.0 |
| `` | 9.8 |
| `` | 9.0 |
| `` | 1.1 |
| `` | 1.3 |
| `` | 1.1 |
| `` | 5.8 |
| `` | 372.6 |
| `` | 340.1 |
| `` | 2.9 |
| `` | 126.3 |
| `` | 207.3 |
| `` | 209.2 |
| `` | 212.2 |
| `` | 2.5 |
| `` | 1.0 |
| `` | 1.0 |
| `` | 7.6 |
| `` | 1.0 |
| `` | 18.4 |
| `` | 1.4 |
| `` | 339.2 |
| `` | 316.8 |
| `` | 49.0 |
| `(sum` | 4630.8 |

**Sum of medians: 4,631 ms over 45 endpoints.** The slowest are the ones that
load whole tables into pandas or Python (`/api/assistant/review` 671 ms,
`cleanup` 533 ms, movement highlights/trips/detail 317–373 ms,
`/api/transactions` 209 ms).

## After Phase 1 (characterisation tests)

Production code unchanged. Added golden tests (`backend/tests/test_golden_*.py`,
`test_zz_route_coverage.py`, 1,477 lines) and **125 snapshot files** under
`backend/tests/snapshots/` (1.4 MB of JSON, synthetic data only):

| Suite | What it pins |
|---|---|
| `api_read` | 89 GET variants on the frozen demo DB, the empty DB, analytics with an invented investment history (CAGR, forecast, 8 FIRE cases) |
| `api_write` | every POST/PUT/PATCH/DELETE flow with its follow-up GETs, app startup/shutdown |
| `integrations` | Enable Banking (BBVA, Revolut), Binance, IB Flex: HTTP replies, outbound calls, rows written |
| `scheduler` | run-now with per-integration failures, due/interval/disabled logic, thread lifecycle |
| `importers` | all 7 file adapters: preview, confirm, idempotent re-import, `detect()` matrix, errors |
| `tools` | 67 chat tool calls (exact strings the LLM sees) and MCP returning the same data, both tool listings, chat edge cases, AI insights |
| `privacy` | no coordinates in chat/MCP output, secrets masked and encrypted at rest, access-log redaction |

`test_zz_route_coverage.py` fails if any `/api` route has no golden test: **all
99 method/route pairs are covered**. Time is frozen at 2026-11-15 12:00 UTC with
freezegun; the network is replaced by `FakeWeb` (httpx, urllib), a fake Binance
client and a fake LLM. One existing nondeterminism was found and tolerated:
`monthly_review` orders `category_changes` ties from a `set` (hash-seed order),
so that list is compared sorted.

- `pytest backend/tests/`: **328 tests, 8.6 s** (most of the added time is
  per-file import and RSA key generation for the Enable Banking JWT).
- **Line coverage: 97%** overall (4,500 statements, 135 missed), up from 78%.

| Module | Statements | Cover |
|---|---|---|
| `adapters/__init__.py` | 23 | 87% |
| `write_tools.py` | 137 | 91% |
| `adapters/snapshot_csv.py` | 77 | 91% |
| `main.py` | 55 | 91% |
| `geo.py` | 131 | 93% |
| `adapters/interactive_brokers.py` | 106 | 93% |
| `finance_tools.py` | 144 | 94% |
| `movement_import.py` | 198 | 94% |
| `adapters/binance.py` | 119 | 94% |
| `assistant_tools.py` | 145 | 94% |
| `routers/binance.py` | 83 | 95% |
| `database.py` | 325 | 95% |
| `routers/assistant.py` | 106 | 96% |
| `routers/chat.py` | 56 | 96% |
| `stock_positions.py` | 66 | 97% |
| `adapters/american_express.py` | 67 | 97% |
| `enablebanking.py` | 78 | 97% |
| `adapters/bbva.py` | 84 | 98% |
| `routers/analytics.py` | 213 | 98% |
| `routers/accounts.py` | 56 | 98% |
| `usage_tools.py` | 185 | 98% |
| `mcp_server.py` | 76 | 99% |
| `movement_tools.py` | 860 | 99% |
| `routers/revolut.py` | 96 | 99% |
| `routers/ib.py` | 106 | 99% |
| `adapters/base.py` | 8 | 100% |
| `budget_math.py` | 23 | 100% |
| `categoriser.py` | 31 | 100% |
| `domain.py` | 64 | 100% |
| `fuel_prices_seed.py` | 1 | 100% |
| `routers/__init__.py` | 0 | 100% |
| `routers/balances.py` | 30 | 100% |
| `routers/bbva.py` | 99 | 100% |
| `routers/budgets.py` | 112 | 100% |
| `routers/categories.py` | 74 | 100% |
| `routers/import_.py` | 56 | 100% |
| `routers/movements.py` | 170 | 100% |
| `routers/settings.py` | 16 | 100% |
| `routers/stock_positions.py` | 29 | 100% |
| `routers/sync.py` | 33 | 100% |
| `routers/transactions.py` | 28 | 100% |
| `routers/usage.py` | 20 | 100% |
| `scheduler.py` | 114 | 100% |
