"""Predictions and Goal Calculator endpoints (logic in services/analytics.py)."""
from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, field_validator

from backend.routers.deps import Ctr
from backend.services import analytics
from backend.services.analytics import NotEnoughData

router = APIRouter(prefix="/api/analytics", tags=["analytics"])


class FireParams(BaseModel):
    target_amount: float
    annual_return_pct: float = 7.0       # nominal, on invested assets
    cash_return_pct: float = 2.0         # nominal, on cash-like accounts
    inflation_pct: float = 2.0
    monthly_contribution: float | None = None   # today's money
    withdrawal_rate_pct: float = 4.0
    monthly_expenses: float | None = None       # today's money

    @field_validator("withdrawal_rate_pct")
    @classmethod
    def withdrawal_rate_must_be_positive(cls, v: float) -> float:
        if v <= 0:
            raise ValueError("withdrawal_rate_pct must be greater than 0")
        return v

    @field_validator("annual_return_pct", "cash_return_pct", "inflation_pct")
    @classmethod
    def rate_must_be_above_minus_100(cls, v: float) -> float:
        if v <= -100:
            raise ValueError("rates must be greater than -100%")
        return v


def _or_422(fn, *args):
    try:
        return fn(*args)
    except NotEnoughData as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.get("/account-returns")
def account_returns(c: Ctr):
    return _or_422(analytics.account_returns, c)


@router.get("/forecast")
def forecast(c: Ctr, months_ahead: int = Query(default=12, ge=1, le=120)):
    return _or_422(analytics.forecast, c, months_ahead)


@router.post("/fire")
def fire_projection(params: FireParams, c: Ctr):
    return _or_422(analytics.fire_projection, c, params)
