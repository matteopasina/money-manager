# worker-ts

The TypeScript port of the Fuoco backend as a Cloudflare Worker (Hono + D1).
Plan, status and conventions: `docs/refactor/typescript-port.md`.

```bash
make ts-test                                   # from the repo root
cp wrangler.example.toml wrangler.toml         # then set the real database_id (never commit it)
npx wrangler dev                               # local; set ALLOW_UNAUTHENTICATED=true in .dev.vars
```
