"""Monthly budgets (logic in services/budgets.py)."""
from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from backend.errors import Conflict, NotFound
from backend.routers.deps import Ctr
from backend.services import budgets
from backend.services.budgets import InvalidBudget

router = APIRouter(prefix="/api/budgets", tags=["budgets"])


class BudgetIn(BaseModel):
    category_name: str
    monthly_amount: float = Field(gt=0)
    rollover: bool = False
    active: bool = True


def _http(fn, *args):
    try:
        return fn(*args)
    except NotFound as exc:
        raise HTTPException(404, str(exc))
    except InvalidBudget as exc:
        raise HTTPException(400, str(exc))
    except Conflict as exc:
        raise HTTPException(409, str(exc))


@router.get("")
def list_budgets(c: Ctr):
    return budgets.overview(c)


@router.post("", status_code=201)
def create_budget(body: BudgetIn, c: Ctr):
    return _http(budgets.create, c, body.category_name, body.monthly_amount, body.rollover, body.active)


@router.put("/{budget_id}")
def update_budget(budget_id: int, body: BudgetIn, c: Ctr):
    _http(budgets.update, c, budget_id, body.category_name, body.monthly_amount, body.rollover, body.active)
    return {"ok": True}


@router.delete("/{budget_id}")
def remove_budget(budget_id: int, c: Ctr):
    c.budgets.delete(budget_id)
    return {"ok": True}


@router.get("/history")
def budget_history(c: Ctr, months: int = Query(default=6, ge=1, le=36)):
    return budgets.history(c, months)


@router.get("/suggest")
def suggest_budgets(c: Ctr):
    return budgets.suggestions(c)
