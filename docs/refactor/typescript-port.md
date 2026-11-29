# TypeScript port of the backend (Cloudflare Worker)

**Why.** On the Workers free plan a request gets about 10 ms of CPU, enforced
loosely. The Python Worker (Pyodide) spends 30–150 ms of CPU on trivial
requests, so heavy pages still return occasional 503s. A TypeScript Worker
starts in a few milliseconds, bundles to ~100 KB instead of a Python runtime,
and does the same SQL on the same D1 database.

**How.** The Python backend stays the reference implementation. Its golden
snapshots (`backend/tests/snapshots/`) are the contract: the TS Worker replays
the same requests on the same synthetic demo DB and must return the same status
and body. A route counts as ported only when its snapshots pass in
`worker-ts/test/golden.test.ts`. Once every route is ported, the TS Worker
replaces the Python one under the same Worker name, D1 database and secrets.
No data migration is needed.

```bash
make ts-test     # builds the demo fixture (synthetic, gitignored), typechecks, runs vitest on workerd + D1
```

## Layout (`worker-ts/`)

| File | Python counterpart |
| --- | --- |
| `src/app.ts` | `backend/app.py` + the Worker middleware in `backend/cloudflare/worker.py` |
| `src/context.ts` | `backend/container.py` |
| `src/access.ts` | `backend/cloudflare/access.py` (WebCrypto RS256, fails closed) |
| `src/clock.ts` | `Clock` / `ZonedClock` |
| `src/db.ts`, `src/repositories/` | `backend/db/` (all SQL lives in repositories) |
| `src/validation.ts`, `src/body.ts` | FastAPI/pydantic 422 bodies (query, path, JSON body) |
| `src/errors.ts` | `backend/errors.py` |
| `src/routes/` | `backend/routers/` |
| `test/golden.test.ts` | replays `api_read` / `api_write` snapshots |

The schema stays in `cloudflare/migrations/` (generated from `backend/db/schema.py`),
shared by both Workers.

Things to match exactly:
- Python's `sum()` of floats is compensated (Neumaier) since 3.12. Use `dates.sum`, not `reduce`.
- Months use relativedelta semantics: `dates.addMonths` clamps the day.
- `clock.nowIso()` matches `datetime.now(UTC).isoformat()`.
- 422 bodies follow pydantic's shape (`type`, `loc`, `msg`, `input`, `ctx`).

## Status

Phase 1 is done: scaffold, golden harness, Access check, and 17 of 90 routes.

| Phase | Scope | Routes | State |
| --- | --- | --- | --- |
| 1 | Scaffold, harness, Access; accounts + FX, balances, categories/rules (read), settings (read), transactions | 17 | ✅ goldens pass |
| 2 | Categories/rules writes + categoriser + default seed; settings write; Fernet `SecretStore` (WebCrypto, must read the Python-encrypted values); budgets; stock positions; sync status/settings; usage | ~25 | |
| 3 | Analytics (returns, forecast, FIRE); assistant (insights, cleanup, review, budget risks, rule suggestions); chat + tool registry (OpenAI-compatible HTTP, like `cloudflare/llm.py`) | ~12 | |
| 4 | Integrations: Enable Banking (RS256 via WebCrypto), Binance (HMAC), IB Flex (XML), MSFT; `SyncService`; the cron trigger | ~15 | |
| 5 | Importers (BBVA .xlsx, IB, Binance, snapshot CSV, Amex); movements (Timeline import, offline geocoding from `backend/geodata/`, map, trips, fuel, homes) | ~20 | |
| 6 | Cutover: deploy under the Worker name `fuoco` with the same D1 and secrets; retire `cloudflare/` (Python Worker) | – | |

The 17 routes in Phase 1:
- `GET/POST /api/accounts`, `PATCH /api/accounts/{id}`
- `GET /api/accounts/fx-rates`, `PUT /api/accounts/fx-rates/{currency}`
- `GET/POST /api/balances`, `POST /api/balances/batch`, `PUT/DELETE /api/balances/{id}`
- `GET /api/categories`, `GET /api/categories/rules`
- `GET /api/settings`
- `GET /api/transactions`, `GET /api/transactions/monthly-spend`, `GET /api/transactions/avg-income`, `PATCH /api/transactions/{id}/category`

Golden coverage so far: 17 `api_read` snapshots, plus the `api_write` flows
`accounts_and_fx`, `balances` and `transaction_category`.

## Rules carried over

- No personal data in fixtures. `test/fixtures/demo.json` is generated from
  `scripts/seed_demo_db.py` (invented data) and gitignored.
- Account identifiers stay out of the repo. `wrangler.example.toml` is the
  template, and `wrangler.toml` is gitignored. Secrets are `ACCESS_TEAM_DOMAIN`,
  `ACCESS_AUD` and (from Phase 2) `FERNET_KEY`.
- Privacy rules carry over unchanged:
  - `run_sql` cannot see `app_settings`, `ui_events` or `movement_*`;
  - no coordinates in chat/MCP output;
  - secrets are write-only (`__secret__`);
  - `/api/movements` query strings stay out of logs.
