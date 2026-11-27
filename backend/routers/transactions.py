
from fastapi import APIRouter, Query
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from backend.routers.deps import Ctr

router = APIRouter(prefix="/api/transactions", tags=["transactions"])


class CategoryUpdate(BaseModel):
    category: str | None = None


def _json_float(value):
    # The list endpoint has always serialised floats with 10 decimal places.
    return round(value, 10) if isinstance(value, float) else value


@router.get("")
def list_transactions(
    c: Ctr,
    account_id: int | None = Query(None),
    start: str | None = Query(None),
    end: str | None = Query(None),
):
    # JSONResponse skips FastAPI's per-value jsonable_encoder: tens of thousands of plain rows.
    return JSONResponse([{k: _json_float(v) for k, v in row.items()}
                         for row in c.transactions.rows(account_id=account_id, start=start, end=end)])


@router.patch("/{transaction_id}/category")
def update_category(transaction_id: int, body: CategoryUpdate, c: Ctr):
    c.transactions.update_category(transaction_id, body.category)
    return {"ok": True}


@router.get("/monthly-spend")
def monthly_spend(c: Ctr, months: int = Query(default=6, ge=1, le=120)):
    return {"monthly_spend": c.transactions.cash_flow_averages(c.clock.today(), months)["spending"]}


@router.get("/avg-income")
def avg_income(c: Ctr):
    averages = c.transactions.cash_flow_averages(c.clock.today())
    return {"mean": averages["income"], "median": averages["income_median"]}
