# TypeScript port of the backend (Cloudflare Worker)

**Status: done, and the Python backend is gone.**

- **2026-11-29:** the TypeScript Worker reached parity. It serves every route
  the Python backend served, and every Python golden snapshot passes against
  it. It replaced the Python Worker under the same name, D1 database and
  secrets.
- **2026-11-30:** the Python code was removed. The local server, the MCP
  server and the tests are all TypeScript now:
  - `backend/` runs on Cloudflare and under Node (`make local`);
  - MCP is served at `/api/mcp` and over stdio;
  - the golden snapshots and their fixture live in `backend/test/`;
  - the Python unit tests were ported alongside them, 302 tests in all.

## Why

On the Workers free plan a request gets about 10 ms of CPU, enforced loosely.
The Python Worker (Pyodide) spends 30–150 ms of CPU even on trivial
requests, and the heavy pages often returned 503s. The TypeScript Worker runs
the same SQL on the same D1 database, without a Python runtime.

## Performance

Both Workers ran under `wrangler dev` with local D1, on the same synthetic data.
The data was the old Python seeder's large demo: 85,000 rows, about twice
the size of a real database. The figures are the median of 7 warm requests.

| Endpoint | Python | TypeScript | Speed-up |
| --- | ---: | ---: | ---: |
| /api/transactions | 573 ms | 174 ms | 3.3× |
| /api/analytics/account-returns | 315 ms | 90 ms | 3.5× |
| /api/assistant/insights | 291 ms | 83 ms | 3.5× |
| /api/assistant/review | 918 ms | 147 ms | 6.2× |
| /api/assistant/cleanup | 473 ms | 125 ms | 3.8× |
| /api/movements/highlights | 883 ms | 249 ms | 3.6× |
| /api/movements/trips | 689 ms | 191 ms | 3.6× |
| /api/movements/map (world) | 853 ms | 219 ms | 3.9× |
| /api/movements/fuel | 65 ms | 14 ms | 4.5× |
| All 19 endpoints measured | 6127 ms | 1593 ms | **3.8×** |

On the same data, the parsed JSON of all 19 endpoints was identical between
the two Workers. The only differences were timestamps and the usage counters.

Bundle size:
- The Worker uploads 2.6 MB (1.2 MB gzipped), and 2.3 MB of that is the
  offline geodata.
- The code itself is about 120 KB.

## How parity was checked

The Python golden tests were replayed against the TypeScript app, on the same
demo DB with "today" frozen, with fakes that recorded the same outbound calls
and model requests. Those snapshots and that fixture are now the backend's
own tests (`backend/test/snapshots/`, `backend/test/fixtures/demo.json`).

| Test file | Python golden it replaced |
| --- | --- |
| `golden.read.test.ts` | `test_golden_api_read` (every GET, the empty DB, investment history) |
| `golden.write.test.ts` | `test_golden_api_write` (every mutating flow, Timeline import, start-up) |
| `golden.importers.test.ts` | `test_golden_importers` (all 7 adapters, errors, detection) |
| `golden.integrations.test.ts` | `test_golden_integrations` (Enable Banking ×2, Binance, IB Flex) |
| `golden.scheduler.test.ts` | `test_golden_scheduler` (due logic, isolation, run-now per integration, cron limit) |
| `golden.tools.test.ts` | `test_golden_tools` + `test_golden_privacy`, plus MCP |

The Python unit tests have TypeScript counterparts:

| TypeScript test file | Python unit tests it covers |
| --- | --- |
| `usage.test.ts` | usage |
| `categoriser.test.ts` | categoriser |
| `adapters.test.ts` | Amex, BBVA |
| `tools.test.ts` | `run_sql`, write tools, spending consistency, stock positions |
| `finance.test.ts` | cash-flow audit, accounts, analytics |
| `assistant_budgets.test.ts` | assistant, budgets, chat models |
| `connections.test.ts` | connections |
| `movements.test.ts` | movements |
| `adapters_platform.test.ts` | the Worker adapters |

`secrets.test.ts` checks that Fernet tokens made by Python's cryptography
read back identically.

## Where the TypeScript differs, on purpose

- **Whole-number floats.** JSON numbers print as `5` where Python printed
  `5.0`. They are equal as values, and the frontend parses JSON.
- **Spending changes in the monthly review.** Ties sort by category name.
  Python iterated a set, so its order was arbitrary.
- **Start-up seeding.** It inserts only missing default categories. An
  ignored multi-row `INSERT OR IGNORE` still uses up AUTOINCREMENT ids on D1.
- **`get_schema`.** It hides D1's own tables (`_cf_*`, `d1_migrations`).
- **`run_sql`.** D1 has no read-only connection, so a write keyword is
  refused before the query runs. This is the same guard the Python Worker used.
- **Timeline import.** The upload is streamed, so a large export never sits
  in memory as one string.
- **Latest month for the review.** It comes from one SQL `MAX` instead of
  reading every transaction.
- **Platform-specific pieces, rebuilt rather than ported:**
  - the sync thread: the cron trigger online, a 30-minute timer locally;
  - uvicorn's access-log filter: the TypeScript server never logs query strings;
  - the MCP server: now part of the app, at `/api/mcp` online and locally, and over stdio.
- **Upgrading legacy local schemas.** Python's migrations upgraded pre-2026
  local databases (for example, old `accounts` columns). The TypeScript app
  applies `migrations/*.sql` (`CREATE TABLE IF NOT EXISTS`), so a database
  last opened by the Python app works, but a much older one should be opened
  once by a Python release before 2026-11-30.

## Python semantics kept on purpose (`src/py.ts`)

These are what make the snapshots match:
- `sum()` of floats is Neumaier-compensated;
- `round()` rounds half to even on the exact binary value;
- `repr(float)`;
- `float()` / `int()` parsing and their error text;
- Unicode-aware `\b` in regular expressions;
- `str.title()`;
- `Counter.most_common` tie order;
- relativedelta month arithmetic;
- pydantic's 422 bodies.

## Cutover (done 2026-11-29)

`make deploy` replaced the Python Worker under the Worker name `fuoco`. The
URL, the D1 database, the secrets (`FERNET_KEY`, `ACCESS_TEAM_DOMAIN`,
`ACCESS_AUD`) and the Access application all stayed the same. The last
Python version was `f6e56918-dae4-4996-bcb7-4cdbef826a54`.
