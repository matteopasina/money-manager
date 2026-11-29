"""The app inside a Cloudflare Python Worker (entry point: cloudflare/src/entry.py).

Bindings and settings come from the Worker `env` (cloudflare/wrangler.toml):

- DB                  D1 database (schema from cloudflare/migrations/)
- FERNET_KEY          secret: the Fernet key secret settings are encrypted with
                      (the content of finances.db.key when importing a local DB)
- ACCESS_TEAM_DOMAIN  e.g. "yourteam.cloudflareaccess.com"
- ACCESS_AUD          the Access application's AUD tag
- TIMEZONE            IANA zone for "today" (Workers run in UTC)
- ALLOW_UNAUTHENTICATED  "true" only for wrangler dev on your own machine

The Container is built once per isolate, on the first request or cron run.
"""
from __future__ import annotations

from datetime import UTC, date, datetime
from typing import Any
from zoneinfo import ZoneInfo

from fastapi import Request
from fastapi.responses import JSONResponse

from backend.app import create_app
from backend.cloudflare.access import AccessVerifier
from backend.config import Settings
from backend.container import Container
from backend.db.seed import mark_seeded, seed_is_current
from backend.services import usage as usage_service

app = create_app()
_state: dict[str, Any] = {}


class ZonedClock:
    def __init__(self, zone: str):
        self.zone = ZoneInfo(zone)

    def now(self) -> datetime:
        return datetime.now(UTC)

    def local_now(self) -> datetime:
        return datetime.now(self.zone).replace(tzinfo=None)

    def today(self) -> date:
        return self.local_now().date()


class CronSyncScheduler:
    """Auto-sync runs from the Cron Trigger (Default.scheduled), not a thread."""

    def start(self) -> None:
        return None

    def stop(self) -> None:
        return None


def _env(env: Any, name: str, default: str = "") -> str:
    value = getattr(env, name, None)
    return default if value is None else str(value)


def _js(value: dict) -> Any:  # pragma: no cover - Worker only
    from js import Object
    from pyodide.ffi import to_js
    return to_js(value, dict_converter=Object.fromEntries)


def build_http() -> Any:  # pragma: no cover - runs only inside a Worker (checked in wrangler dev)
    from js import AbortSignal, fetch
    from pyodide.ffi import run_sync

    from backend.cloudflare.fetch import FetchHttpClient
    return FetchHttpClient(fetch, run_sync, _js, timeout_signal=lambda seconds: AbortSignal.timeout(int(seconds * 1000)))


def build_rs256() -> Any:  # pragma: no cover - runs only inside a Worker (checked in wrangler dev)
    from js import Uint8Array, crypto
    from pyodide.ffi import run_sync, to_js

    from backend.cloudflare.webcrypto import WebCryptoRs256
    algorithm = _js({"name": "RSASSA-PKCS1-v1_5", "hash": "SHA-256"})

    def import_key(der: bytes) -> Any:
        return run_sync(crypto.subtle.importKey("pkcs8", to_js(der), algorithm, False, to_js(["sign"])))

    def sign(key: Any, data: bytes) -> bytes:
        return bytes(Uint8Array.new(run_sync(crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, to_js(data)))).to_bytes())

    return WebCryptoRs256(import_key, sign)


def build_container(env: Any) -> Container:  # pragma: no cover - runs only inside a Worker (checked in wrangler dev)
    """The real Workers adapters (imports that exist only inside a Worker)."""
    from pyodide.ffi import run_sync

    from backend.cloudflare.binance_rest import BinanceRestClient
    from backend.cloudflare.d1 import D1Database
    from backend.cloudflare.llm import HttpLlmClient
    from backend.security.secrets import FernetSecretStore

    key = _env(env, "FERNET_KEY")
    if not key:
        raise RuntimeError("Set the FERNET_KEY secret (wrangler secret put FERNET_KEY)")
    http = _state.get("http") or build_http()
    clock = ZonedClock(_env(env, "TIMEZONE", "UTC"))
    container = Container(
        Settings(db_path=":d1:"), clock=clock, secrets=FernetSecretStore.from_key(key), http=http,
        database=D1Database(env.DB, run_sync, raw_options=_js({"columnNames": True})),
        llm=HttpLlmClient(http), binance_client=lambda k, s: BinanceRestClient(http, clock, k, s),
        sync_scheduler=CronSyncScheduler(), rs256=build_rs256())
    # Defaults are seeded once per version of them, not on every cold start
    # (the schema itself comes from wrangler migrations).
    with container.database.connect() as conn:
        current = seed_is_current(conn)
    if not current:
        container.init_db()
        with container.database.connect() as conn:
            mark_seeded(conn)
    usage_service.purge_old(container)
    return container


def container_for(env: Any) -> Container:
    if "container" not in _state:
        _state["container"] = build_container(env)
    return _state["container"]


def _access(env: Any) -> None:
    """Read the Access settings once per isolate, before anything touches D1."""
    if "open" in _state:
        return
    team, aud = _env(env, "ACCESS_TEAM_DOMAIN"), _env(env, "ACCESS_AUD")
    if team and aud:
        _state["http"] = _state.get("http") or build_http()
        _state["access"] = AccessVerifier(_state["http"], team, aud)
    else:
        _state["access"] = None
    _state["open"] = _env(env, "ALLOW_UNAUTHENTICATED").lower() == "true"


def authorised(request: Request) -> bool:
    if _state.get("open"):
        return True
    verifier = _state.get("access")
    return verifier is not None and verifier.verify(request.headers.get("cf-access-jwt-assertion"))


@app.middleware("http")
async def bind_worker_env(request: Request, call_next):
    env = request.scope.get("env")
    _access(env)
    if request.url.path.startswith("/api") and not authorised(request):
        return JSONResponse({"detail": "Cloudflare Access is required"}, status_code=403)
    app.state.container = container_for(env)
    return await call_next(request)


def run_scheduled(env: Any) -> None:
    """Cron Trigger every 30 minutes: the first due integration (in the
    usual order), one per run; with a 24 h interval all of them stay current."""
    container_for(env).sync.run_all(limit=1)   # one sync per run: each run has its own CPU allowance
