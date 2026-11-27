"""AI-oriented helper endpoints for proactive finance guidance (services/assistant.py)."""
from fastapi import APIRouter

from backend.routers.deps import Ctr
from backend.services import assistant

router = APIRouter(prefix="/api/assistant", tags=["assistant"])


@router.get("/insights")
def dashboard_insights(c: Ctr):
    fallback = assistant.fallback_insights(c)
    insights = assistant.ai_insights(c, fallback) or fallback
    return {
        "insights": [i.model_dump() for i in insights],
        "generated_at": c.clock.local_now().isoformat(),
        "ai_enabled": bool(c.app_settings.get("llm_model", "")),
    }


@router.get("/cleanup")
def cleanup_queue(c: Ctr, limit: int = 80):
    return assistant.find_uncategorized_transactions(c, limit=limit)


@router.get("/keyword-rule-suggestions")
def keyword_rule_suggestions(c: Ctr, limit: int = 12):
    return assistant.suggest_keyword_rules(c, limit=limit)


@router.get("/budget-risks")
def budget_risks(c: Ctr, month: str | None = None):
    return assistant.budget_risk_report(c, month=month)


@router.get("/review")
def monthly_review(c: Ctr, month: str | None = None):
    return assistant.monthly_review(c, month=month)
