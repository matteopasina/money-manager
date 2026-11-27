from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from backend.routers.deps import Ctr

router = APIRouter(prefix='/api/stock-positions', tags=['stock-positions'])


class PositionIn(BaseModel):
    quantity: float = Field(ge=0, allow_inf_nan=False)


@router.get('')
def list_positions(c: Ctr):
    accounts = {a.id: a for a in c.accounts.list()}
    return [dict(account_id=int(i), account=accounts[int(i)].name, symbol='MSFT', **p)
            for i, p in c.msft.positions().items() if int(i) in accounts]


@router.put('/{account_id}')
def save_position(account_id: int, body: PositionIn, c: Ctr):
    account = c.accounts.get(account_id)
    if account is None:
        raise HTTPException(404, 'Account not found')
    if account.account_type != 'stocks':
        raise HTTPException(422, 'Choose a stock account')
    c.msft.save_quantity(account_id, body.quantity)
    return {'ok': True}


@router.post('/sync')
def sync_positions(c: Ctr):
    try:
        message = c.msft.sync()
        c.sync.record('msft', 'success', message)
        return {'message': message}
    except Exception as exc:
        c.sync.record('msft', 'error', str(exc)[:300])
        raise HTTPException(502, 'MSFT valuation unavailable; previous balances preserved. ' + str(exc)[:200]) from exc
