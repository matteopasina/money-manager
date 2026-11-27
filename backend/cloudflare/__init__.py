"""Cloudflare Workers adapters for the ports in backend/ports.py.

Nothing here imports Pyodide or the `js` module at import time: the code runs
locally under tests (with fakes) and inside a Python Worker (backend/cloudflare/
worker.py wires the real bindings)."""
