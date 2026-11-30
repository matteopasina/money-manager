# backend

The Fuoco backend: one TypeScript app (Hono) that runs as a Cloudflare Worker
on D1 and, locally, under Node on a SQLite file. Architecture and conventions:
`../CLAUDE.md`. Deploying: `../docs/cloudflare-deploy.md`.

```bash
npm test                                   # vitest on workerd + D1 (golden snapshots included)
npm run local                              # Node + SQLite (DB_PATH, default ./finances.db), http://127.0.0.1:8787
npm run mcp                                # MCP over stdio on the local database
npm run demo-db -- /tmp/fuoco-demo.db      # invented demo data
npm run export-sql -- ../finances.db /tmp/out.sql   # local rows → D1
npx wrangler dev                           # the Worker locally (needs wrangler.toml and .dev.vars)
```
