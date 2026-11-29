.PHONY: dev mcp install-hooks lint typecheck test test-d1 check worker-build worker-dev ts-fixture ts-test

dev:
	.venv/bin/uvicorn backend.main:app --reload --reload-dir backend & cd frontend && npm install && npm run dev

mcp:
	.venv/bin/python -m backend.mcp_server

install-hooks:
	git config core.hooksPath .githooks
	@echo "Pre-commit secret scanning enabled. Install the scanner with: brew install gitleaks"

# Dev tools: .venv/bin/pip install -r requirements-dev.txt
lint:
	.venv/bin/ruff check backend scripts

typecheck:
	.venv/bin/mypy

# Fails below the coverage floor in pyproject.toml ([tool.coverage.report] fail_under).
test:
	.venv/bin/coverage run -m pytest -q
	.venv/bin/coverage report --skip-covered

# The same suite through the D1 adapter (backend/cloudflare/d1.py) over a fake D1 binding.
test-d1:
	FUOCO_TEST_D1=1 .venv/bin/pytest -q

check: lint typecheck test test-d1

# Cloudflare Worker (docs/cloudflare-deploy.md). Needs uv and Node.
worker-build:
	.venv/bin/python scripts/build_worker.py

worker-dev: worker-build
	cd cloudflare && npm install --no-audit --no-fund && uv run pywrangler dev

# TypeScript Worker (worker-ts/, docs/refactor/typescript-port.md): the Python
# golden snapshots replayed against it on a local D1.
worker-ts/test/fixtures/demo.json: scripts/seed_demo_db.py scripts/export_d1.py scripts/export_ts_fixture.py backend/db/schema.py
	.venv/bin/python scripts/export_ts_fixture.py

ts-fixture: worker-ts/test/fixtures/demo.json

ts-test: ts-fixture
	cd worker-ts && npm install --no-audit --no-fund && npx tsc --noEmit && npx vitest run
