"""Local usage monitoring: batched event writes, aggregated summary, markdown export.

All logic and privacy validation lives in services/usage.py.
"""
from typing import Any

from fastapi import APIRouter, Query
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field

from backend.routers.deps import Ctr
from backend.services import usage as usage_tools

router = APIRouter(prefix="/api/usage", tags=["usage"])


class EventBatch(BaseModel):
    events: list[Any] = Field(default_factory=list, max_length=usage_tools.MAX_BATCH)


@router.post("/events")
def post_events(batch: EventBatch, c: Ctr):
    return usage_tools.record_events(c, batch.events)


@router.get("/summary")
def get_summary(c: Ctr, days: int = Query(90, ge=1, le=usage_tools.RETENTION_DAYS)):
    return usage_tools.summary(c, days)


@router.get("/summary.md", response_class=PlainTextResponse)
def get_summary_markdown(c: Ctr, days: int = Query(90, ge=1, le=usage_tools.RETENTION_DAYS)):
    return PlainTextResponse(usage_tools.summary_markdown(c, days), media_type="text/markdown; charset=utf-8")


@router.delete("/events")
def delete_events(c: Ctr):
    return {"deleted": usage_tools.clear_events(c)}
