from fastapi import APIRouter
from pydantic import BaseModel

from backend.routers.deps import Ctr
from backend.security.secrets import SECRET_MASK, SECRET_SETTINGS

router = APIRouter(prefix="/api/settings", tags=["settings"])


class SettingUpdate(BaseModel):
    value: str


@router.get("")
def get_all_settings(c: Ctr):
    """All settings, secrets masked: API keys, tokens and private keys are
    write-only here — the frontend only ever sees SECRET_MASK ("a value is
    saved"). Sync and chat read the real values server-side."""
    return {key: (SECRET_MASK if key in SECRET_SETTINGS and value else value)
            for key, value in c.app_settings.stored().items()}


@router.put("/{key}")
def update_setting(key: str, body: SettingUpdate, c: Ctr):
    # Writing the mask back means "unchanged": save-all flows must not
    # clobber a stored secret with the placeholder string.
    if key in SECRET_SETTINGS and body.value == SECRET_MASK:
        return {"ok": True, "unchanged": True}
    c.app_settings.set(key, body.value)
    return {"ok": True}
