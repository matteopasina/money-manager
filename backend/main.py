import logging
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from backend import database as db
from backend.config import Settings
from backend.container import Container
from backend import scheduler
from backend import usage_tools
from backend.routers import accounts, balances, budgets, transactions, categories, import_, settings, analytics, chat, assistant, ib, binance, bbva, revolut, sync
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
db.configure(app.state.container.database)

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
app.include_router(bbva.router)
app.include_router(revolut.router)
app.include_router(sync.router)
app.include_router(budgets.router)
app.include_router(stock_positions.router)
app.include_router(movements.router)
app.include_router(usage.router)

# Initialise DB on startup
@app.on_event("startup")
def startup():
    db.init_db()
    usage_tools.purge_old()
    scheduler.init_scheduler()


@app.on_event("shutdown")
def shutdown():
    scheduler.shutdown_scheduler()


# Serve React SPA in production (after `npm run build`)
_STATIC = Path(__file__).parent / "static" / "dist"
if _STATIC.exists():
    app.mount("/assets", StaticFiles(directory=str(_STATIC / "assets")), name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    async def spa_fallback(full_path: str):
        index = _STATIC / "index.html"
        return FileResponse(str(index))
