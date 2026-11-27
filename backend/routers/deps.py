"""FastAPI dependencies: the request's Container and shared lookups."""
from __future__ import annotations

from typing import Annotated

from fastapi import Depends, HTTPException, Request

from backend.container import Container
from backend.domain import Account


def get_container(request: Request) -> Container:
    return request.app.state.container


Ctr = Annotated[Container, Depends(get_container)]


def require_account(c: Container, account_id: int) -> Account:
    """The account an import or sync writes to; 400 when it does not exist."""
    account = c.accounts.get(account_id)
    if account is None:
        raise HTTPException(400, f"Account {account_id} not found")
    return account
