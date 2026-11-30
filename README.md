# Money Manager

A personal finance tracker for people with multiple accounts and currencies. Track net worth over time, analyse spending, forecast growth, plan for financial independence, and see where you have been — online on Cloudflare (Workers + D1, behind Cloudflare Access) or locally on your own computer, from the same code.

![Dashboard](frontend/src/assets/hero.png)

## Features

- **Dashboard** — net worth snapshot, account allocation, recent transactions
- **Transactions** — searchable table with inline category assignment and keyword-based auto-categorisation
- **Budgets** — monthly caps per category or on all spending, with optional rollover
- **Predictions** — trend forecast and per-account returns (Modified Dietz, annualised)
- **Goals** — FIRE calculator in today's money, with detected savings and returns
- **Spostamenti** — Google Timeline history on a globe, trips, fuel reconciliation; reverse geocoding is offline
- **Connections** — BBVA and Revolut (Enable Banking), Interactive Brokers (Flex), Binance, MSFT valuations; auto-sync
- **Import** — BBVA, Amex Italy, Interactive Brokers, Binance and snapshot-CSV adapters
- **AI chat** — ask questions about your finances with any OpenAI-compatible provider (OpenAI, Anthropic, Gemini…)
- **MCP** — the same tools for outside AI clients: `/api/mcp` online, stdio locally

## Stack

| Layer | Tech |
|---|---|
| Backend | TypeScript, Hono; Cloudflare Worker + D1 online, Node + SQLite locally |
| Frontend | React 19, TypeScript, Vite, Plotly.js, MapLibre |

## Run it

### Online (Cloudflare)

See [docs/cloudflare-deploy.md](docs/cloudflare-deploy.md): a Worker, a D1 database, Cloudflare Access in front.

### Locally

Node 22.13 or later.

```bash
make install
make local                      # http://127.0.0.1:8787 on ./finances.db (created if missing)
make dev                        # the same, with the Vite dev server on :5173 for frontend work
DB_PATH=/path/to/other.db make local
```

The local server only listens on 127.0.0.1. Credential settings are encrypted
with a key kept in `<database>.key` (created on first run, 0600): keep it next
to the database.

To try the app without your own data:

```bash
make demo-db DB=/tmp/fuoco-demo.db && DB_PATH=/tmp/fuoco-demo.db make local
```

### Docker

```bash
docker build -t money-manager .
docker run -p 8787:8787 -v $(pwd)/finances.db:/data/finances.db -v $(pwd)/finances.db.key:/data/finances.db.key money-manager
```

### MCP

The assistant tools (balances, spending, cash flow, transactions, guarded SQL,
movements without coordinates, and confirmed writes) are offered over MCP too:

- online: `POST https://<your-worker>/api/mcp`, behind Cloudflare Access (an Access service token for the client);
- locally: `make mcp` (stdio), or `{"command": "node", "args": ["<repo>/backend/dist/mcp.mjs"], "env": {"DB_PATH": "<repo>/finances.db"}}`
  in your MCP client's configuration after `cd backend && npm run build:local`.

## Configuration

Settings live in the app (Impostazioni). Nothing needs configuring before the first run.

| Setting | Default | Description |
|---|---|---|
| `base_currency` | `EUR` | Currency used for net worth totals |
| `llm_model` | `gpt-6-luna` | Model for the AI chat: `provider/model` (e.g. `anthropic/claude-sonnet-5-5`, `gemini/gemini-2.0-flash`) or a bare OpenAI/Claude name |
| `llm_api_key` | — | Provider key (encrypted at rest, never sent back to the browser) |

## Importing data

Go to **Importa**, choose an adapter and an account, upload. Re-importing the same file is safe: duplicates are ignored.

To add an adapter, write a module in `backend/src/adapters/` implementing `Adapter` (see `base.ts`) and list it in `registry.ts`.

## Tests

```bash
make check          # typecheck, backend tests (on workerd + D1), frontend tests and lint
```

The backend tests include golden snapshots (`backend/test/snapshots/`) that pin every API response, importer, integration and tool.

## License

MIT
