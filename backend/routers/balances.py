from fastapi import APIRouter
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from backend.routers.deps import Ctr

router = APIRouter(prefix="/api/balances", tags=["balances"])


class BalanceIn(BaseModel):
    account_id: int
    date: str
    amount_native: float
    amount_base: float


class BalanceUpdate(BaseModel):
    amount_native: float
    amount_base: float


@router.get("")
def list_balances(c: Ctr):
    return JSONResponse(c.balances.rows())   # plain rows: skip jsonable_encoder


@router.post("", status_code=201)
def create_balance(body: BalanceIn, c: Ctr):
    return {"inserted": c.balances.upsert([(body.account_id, body.date, body.amount_native, body.amount_base)])}


@router.post("/batch", status_code=201)
def create_balances_batch(rows: list[BalanceIn], c: Ctr):
    return {"inserted": c.balances.upsert([(r.account_id, r.date, r.amount_native, r.amount_base) for r in rows])}


@router.put("/{balance_id}")
def update_balance(balance_id: int, body: BalanceUpdate, c: Ctr):
    c.balances.update(balance_id, body.amount_native, body.amount_base)
    return {"ok": True}


@router.delete("/{balance_id}")
def delete_balance(balance_id: int, c: Ctr):
    c.balances.delete(balance_id)
    return {"ok": True}
