.PHONY: install dev local mcp demo-db test typecheck check build deploy install-hooks

# The backend runs the same code on Cloudflare (Worker + D1) and on this machine
# (Node + a local SQLite file). Node 22.13+ (node:sqlite).
# DB_PATH picks the local database (default: finances.db at the repo root).
DB_PATH ?= $(CURDIR)/finances.db
DB ?= /tmp/fuoco-demo.db

install:
	cd backend && npm install --no-audit --no-fund
	cd frontend && npm install --no-audit --no-fund

# Local app with hot reload: the backend on :8787 and the Vite dev server on
# :5173 proxying /api to it.
dev: install
	cd backend && DB_PATH="$(DB_PATH)" npm run local & cd frontend && npm run dev

# Local app on the built frontend: http://127.0.0.1:8787
local: build
	cd backend && DB_PATH="$(DB_PATH)" npm run local

# MCP over stdio for AI clients on this machine (same tools as the in-app chat).
mcp:
	cd backend && DB_PATH="$(DB_PATH)" npm run mcp

# Invented demo data for trying the app (never your own): make demo-db DB=/tmp/fuoco-demo.db
demo-db:
	cd backend && npm run demo-db -- "$(DB)"

test:
	cd backend && npm test
	cd frontend && npm test -- --run

typecheck:
	cd backend && npx tsc --noEmit
	cd frontend && npx tsc -b

check: typecheck test
	cd frontend && npm run lint

build:
	cd frontend && npm run build

# Cloudflare: needs backend/wrangler.toml (copy wrangler.example.toml, set database_id).
deploy: build
	cd backend && npx wrangler deploy

install-hooks:
	git config core.hooksPath .githooks
	@echo "Pre-commit secret scanning enabled. Install the scanner with: brew install gitleaks"
