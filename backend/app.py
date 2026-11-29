"""The FastAPI app, shared by the local server (backend/main.py) and the
Cloudflare Worker (backend/cloudflare/worker.py). Each sets
app.state.container and its own startup."""
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from backend.errors import DomainError
from backend.routers import (
    accounts,
    analytics,
    assistant,
    balances,
    binance,
    budgets,
    categories,
    chat,
    enable_banking,
    ib,
    import_,
    movements,
    settings,
    stock_positions,
    sync,
    transactions,
    usage,
)


def create_app() -> FastAPI:
    app = FastAPI(title="Money Manager API")

    # Allow Vite dev server to talk to this backend
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["http://localhost:5173", "https://localhost:5173", "http://localhost:3000"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    for router in (accounts.router, balances.router, transactions.router, categories.router, import_.router,
                   settings.router, analytics.router, chat.router, assistant.router, ib.router, binance.router,
                   *enable_banking.routers, sync.router, budgets.router, stock_positions.router, movements.router,
                   usage.router):
        app.include_router(router)

    @app.exception_handler(DomainError)
    def domain_error(_request, exc: DomainError):
        return JSONResponse({"detail": str(exc)}, status_code=exc.status_code)

    # Serve React SPA in production (after `npm run build`). On Cloudflare the
    # static assets are served by the platform instead (cloudflare/wrangler.toml).
    static = Path(__file__).parent / "static" / "dist"
    if static.exists():
        app.mount("/assets", StaticFiles(directory=str(static / "assets")), name="assets")

        @app.get("/{full_path:path}", include_in_schema=False)
        async def spa_fallback(full_path: str):
            return FileResponse(str(static / "index.html"))

    return app
