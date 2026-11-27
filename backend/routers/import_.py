import os
import tempfile
from typing import Any

from fastapi import APIRouter, File, Form, HTTPException, UploadFile

from backend.adapters import REGISTRY
from backend.categoriser import categorise
from backend.routers.deps import Ctr, require_account

router = APIRouter(prefix="/api/import", tags=["import"])


@router.get("/adapters")
def list_adapters():
    return [{"name": name, "file_types": cls.FILE_TYPES, "imports": cls.IMPORTS} for name, cls in REGISTRY.items()]


def _parse_upload(c, file: UploadFile, adapter_name: str, account_id: int):
    """Validate the adapter and account, then parse the upload. Returns (imports_type, records)."""
    if adapter_name not in REGISTRY:
        raise HTTPException(400, f"Unknown adapter: {adapter_name}")
    account = require_account(c, account_id)
    adapter: Any = REGISTRY[adapter_name]()   # transaction adapters also take categorise=
    with tempfile.NamedTemporaryFile(delete=False, suffix=os.path.splitext(file.filename or "file.bin")[1]) as tmp:
        tmp.write(file.file.read())
    try:
        args = (tmp.name, account.id, account.currency, c.app_settings.base_currency(), c.fx.rate)
        if adapter.IMPORTS == "transactions":
            rules = c.categories.rules()
            return adapter.IMPORTS, adapter.parse(*args, categorise=lambda desc, ref: categorise(desc, ref, rules))
        return adapter.IMPORTS, adapter.parse(*args)
    finally:
        os.unlink(tmp.name)


@router.post("/preview")
async def preview(c: Ctr, file: UploadFile = File(...), adapter_name: str = Form(...), account_id: int = Form(...)):
    imports_type, records = _parse_upload(c, file, adapter_name, account_id)
    if imports_type == "transactions":
        rows = [{"date": r.date, "description": r.description, "amount": r.amount,
                 "category": r.category, "reference": r.reference} for r in records]
    else:
        rows = [{"date": r.date, "amount_native": r.amount_native, "amount_base": r.amount_base} for r in records]
    return {"total": len(records), "imports": imports_type, "preview": rows}


@router.post("/confirm")
async def confirm(c: Ctr, file: UploadFile = File(...), adapter_name: str = Form(...), account_id: int = Form(...)):
    imports_type, records = _parse_upload(c, file, adapter_name, account_id)
    if imports_type == "transactions":
        inserted, skipped = c.transactions.insert([vars(r) for r in records])
        return {"inserted": inserted, "skipped": skipped}
    inserted = c.balances.upsert([(r.account_id, r.date, r.amount_native, r.amount_base) for r in records])
    return {"inserted": inserted, "skipped": 0}
