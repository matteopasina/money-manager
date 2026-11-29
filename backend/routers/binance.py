from fastapi import APIRouter, Query

from backend.routers.deps import Ctr

router = APIRouter(prefix="/api/binance", tags=["binance"])


@router.post("/sync/transactions")
def sync_transactions(c: Ctr, account_id: int = Query(...)):
    return c.binance.sync_transactions(account_id)


@router.post("/sync/portfolio")
def sync_portfolio(c: Ctr, account_id: int = Query(...)):
    return c.binance.sync_portfolio(account_id)
