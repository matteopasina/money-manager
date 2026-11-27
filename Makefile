.PHONY: dev mcp install-hooks lint typecheck test check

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

check: lint typecheck test
