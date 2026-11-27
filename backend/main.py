import logging
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from backend import database as db
from backend.config import Settings
from backend.container import Container
from backend.services import usage as usage_service
from backend.errors import IntegrationError
from backend.routers import accounts, balances, budgets, transactions, categories, import_, settings, analytics, chat, assistant, ib, binance, enable_banking, sync
from backend.routers import stock_positions, movements, usage


class _RedactMovementQueries(logging.Filter):
    """Strip query strings (bbox, place keys) from /api/movements access-log lines:
    location data must not end up in logs."""

    def filter(self, record: logging.LogRecord) -> bool:
        args = record.args
        if isinstance(args, tuple) and len(args) >= 3 and isinstance(args[2], str) and args[2].startswith("/api/movements"):
            record.args = (*args[:2], args[2].split("?", 1)[0], *args[3:])
        return True


logging.getLogger("uvicorn.access").addFilter(_RedactMovementQueries())

app = FastAPI(title="Money Manager API")
app.state.container = Container(Settings.from_env())
db.configure(app.state.container)

# Allow Vite dev server to talk to this backend
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "https://localhost:5173", "http://localhost:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Register all routers
app.include_router(accounts.router)
app.include_router(balances.router)
app.include_router(transactions.router)
app.include_router(categories.router)
app.include_router(import_.router)
app.include_router(settings.router)
app.include_router(analytics.router)
app.include_router(chat.router)
app.include_router(assistant.router)
app.include_router(ib.router)
app.include_router(binance.router)
for bank_router in enable_banking.routers:
    app.include_router(bank_router)
app.include_router(sync.router)
app.include_router(budgets.router)
app.include_router(stock_positions.router)
app.include_router(movements.router)
app.include_router(usage.router)

@app.exception_handler(IntegrationError)
def integration_error(_request, exc: IntegrationError):
    return JSONResponse({"detail": str(exc)}, status_code=exc.status_code)


@app.on_event("startup")
def startup():
    container = app.state.container
    container.init_db()
    usage_service.purge_old(container)
    container.sync_scheduler.start()


@app.on_event("shutdown")
def shutdown():
    app.state.container.sync_scheduler.stop()


# Serve React SPA in production (after `npm run build`)
_STATIC = Path(__file__).parent / "static" / "dist"
if _STATIC.exists():
    app.mount("/assets", StaticFiles(directory=str(_STATIC / "assets")), name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    async def spa_fallback(full_path: str):
        index = _STATIC / "index.html"
        return FileResponse(str(index))
