# TypeScript port of the backend (Cloudflare Worker)

**Status: complete.** `worker-ts/` serves every route the Python backend
serves, and every Python golden snapshot passes against it (134 tests).

The Python backend stays in the repo:
- as the reference;
- for local use (`make dev`);
- for the MCP server.

## Why

On the Workers free plan a request gets about 10 ms of CPU, enforced loosely.
The Python Worker (Pyodide) spends 30–150 ms of CPU even on trivial
requests, and the heavy pages often returned 503s. The TypeScript Worker runs
the same SQL on the same D1 database, without a Python runtime.

## Performance

Both Workers ran under `wrangler dev` with local D1, on the same synthetic data.
The data was `scripts/seed_demo_db.py --size large`: 85,000 rows, about twice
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

## How parity is checked

`make ts-test` runs `scripts/export_ts_fixture.py` and then the tests in
`worker-ts/test/` on workerd with D1.

The fixture script builds the golden demo DB with "today" frozen, using the
same code as the pytest fixture. It also writes the test inputs:
- the invented import files;
- the geodata;
- the list of read endpoints;
- a Fernet test vector.

The fixture is gitignored.

The tests replay the Python golden tests:

| Test file | Python golden |
| --- | --- |
| `golden.read.test.ts` | `test_golden_api_read` (every GET, the empty DB, investment history) |
| `golden.write.test.ts` | `test_golden_api_write` (every mutating flow, Timeline import, start-up) |
| `golden.importers.test.ts` | `test_golden_importers` (all 7 adapters, errors, detection) |
| `golden.integrations.test.ts` | `test_golden_integrations` (Enable Banking ×2, Binance, IB Flex) |
| `golden.scheduler.test.ts` | `test_golden_scheduler` (due logic, isolation, run-now per integration, cron limit) |
| `golden.tools.test.ts` | `test_golden_tools` + `test_golden_privacy` |

`secrets.test.ts` checks that the Fernet store reads Python's tokens and
produces identical ones.

The fakes behave like the Python fixtures:
- `fake_web` records the same calls;
- `fake_llm` records the same kwargs;
- `fake_binance` and the clock can be moved forward like freezegun.

A diff from a snapshot is a behaviour change, and the code is what gets fixed.

`backend/tests/test_ts_generated.py`, part of `make check`, fails when these
generated files are stale (regenerate with `scripts/export_ts_seed.py`):
- the default categories, rules, settings and fuel prices (`src/generated/seed.ts`);
- the usage catalog (`src/generated/usageCatalog.ts`);
- the chat tool schemas (`src/generated/toolSchemas.ts`).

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
- **Not ported (platform-specific):**
  - the sync thread (the cron trigger does that job);
  - uvicorn's access-log filter (the Worker never logs query strings);
  - the MCP server (stdio, local).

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

## Cutover (replaces the Python Worker; same D1, same secrets)

```bash
cd frontend && npm run build
cd ../worker-ts && cp wrangler.example.toml wrangler.toml   # set database_id to the one in cloudflare/wrangler.toml
npx wrangler deploy                                        # Worker name "fuoco": same URL, same secrets
```

The secrets (`FERNET_KEY`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`) belong to the
Worker name, so they carry over, and the Cloudflare Access app stays as it is.

To roll back, run `npx wrangler rollback`, or redeploy the Python Worker:

```bash
make worker-build && cd cloudflare && uv run pywrangler deploy
```
