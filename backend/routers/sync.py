from fastapi import APIRouter
from pydantic import BaseModel, field_validator

from backend.routers.deps import Ctr

router = APIRouter(prefix="/api/sync", tags=["sync"])


class SyncSettings(BaseModel):
    enabled: bool
    interval_hours: float

    @field_validator("interval_hours")
    @classmethod
    def positive(cls, v: float) -> float:
        if v < 1:
            raise ValueError("interval_hours must be >= 1")
        return v


@router.get("/status")
def get_status(c: Ctr):
    return c.sync.status()


@router.post("/run-now")
def run_now(c: Ctr):
    """Force-sync all configured integrations, bypassing the interval cache."""
    results = c.sync.run_all(force=True)
    return {**c.sync.status(), "results": results}


@router.put("/settings")
def update_settings(body: SyncSettings, c: Ctr):
    c.app_settings.set("auto_sync_enabled", "true" if body.enabled else "false")
    c.app_settings.set("auto_sync_interval_hours", str(body.interval_hours))
    return {"ok": True}
