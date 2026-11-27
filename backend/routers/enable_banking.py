"""One router per Enable Banking bank (/api/bbva, /api/revolut), built from
the same factory — the banks differ only in their Bank configuration."""
from fastapi import APIRouter, Query

from backend.integrations.enable_banking import BBVA, REVOLUT, Bank
from backend.routers.deps import Ctr


def make_router(bank: Bank) -> APIRouter:
    router = APIRouter(prefix=f"/api/{bank.id}", tags=[bank.id])

    @router.get("/aspsps")
    def list_aspsps(c: Ctr, country: str = Query(default=bank.country), search: str = Query(default=bank.search)):
        """Look up the exact institution entry for a country."""
        return c.banks[bank.id].aspsps(country, search)

    @router.post("/connect")
    def connect(c: Ctr, redirect_uri: str = Query(default="https://localhost:5173/connections")):
        return c.banks[bank.id].connect(redirect_uri)

    @router.post("/exchange-code")
    def exchange_code(c: Ctr, code: str = Query(...)):
        """Called by the frontend after the bank redirects back with ?code=...&state=<bank>."""
        return c.banks[bank.id].exchange_code(code)

    @router.get("/link-status")
    def link_status(c: Ctr):
        return c.banks[bank.id].link_status()

    @router.post("/sync/transactions")
    def sync_transactions(c: Ctr, account_id: int = Query(...), days: int = Query(default=90, ge=1, le=90)):
        return c.banks[bank.id].sync_transactions(account_id, days)

    @router.post("/sync/balances")
    def sync_balances(c: Ctr, account_id: int = Query(...)):
        return c.banks[bank.id].sync_balances(account_id)

    return router


routers = [make_router(REVOLUT), make_router(BBVA)]
