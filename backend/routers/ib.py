from fastapi import APIRouter, Query

from backend.routers.deps import Ctr

router = APIRouter(prefix="/api/ib", tags=["ib"])


@router.post("/sync/transactions")
def sync_transactions(c: Ctr, account_id: int = Query(...)):
    return c.ib.sync_transactions(account_id)


@router.post("/sync/nav")
def sync_nav(c: Ctr, account_id: int = Query(...)):
    return c.ib.sync_nav(account_id)
