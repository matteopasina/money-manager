from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, StringConstraints

from backend.categoriser import recategorise_all
from backend.domain import Category, KeywordRule
from backend.errors import Conflict, NotFound
from backend.routers.deps import Ctr

router = APIRouter(prefix="/api/categories", tags=["categories"])


class CategoryIn(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
    color: str = "#6b7280"
    is_income: bool = False
    is_transfer: bool = False


class KeywordRuleIn(BaseModel):
    keyword: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
    category_name: str
    match_field: Literal["description", "reference", "any"] = "any"
    priority: int = 0


def _cat_out(c: Category):
    return {"id": c.id, "name": c.name, "color": c.color,
            "is_income": c.is_income, "is_transfer": c.is_transfer}


def _rule_out(r: KeywordRule):
    return {"id": r.id, "keyword": r.keyword, "category_name": r.category_name,
            "match_field": r.match_field, "priority": r.priority}


def _category(body: CategoryIn, category_id: int | None = None) -> Category:
    return Category(id=category_id, name=body.name, color=body.color,
                    is_income=body.is_income, is_transfer=body.is_transfer)


def _rule(body: KeywordRuleIn, c, rule_id: int | None = None) -> KeywordRule:
    if body.category_name not in {cat.name for cat in c.categories.list()}:
        raise HTTPException(400, "Rule category not found")
    return KeywordRule(id=rule_id, keyword=body.keyword, category_name=body.category_name,
                       match_field=body.match_field, priority=body.priority)


@router.get("")
def list_categories(c: Ctr):
    return [_cat_out(cat) for cat in c.categories.list()]


@router.post("", status_code=201)
def create_category(body: CategoryIn, c: Ctr):
    try:
        return _cat_out(c.categories.upsert(_category(body)))
    except Conflict as exc:
        raise HTTPException(409, str(exc))


@router.put("/{category_id}")
def update_category(category_id: int, body: CategoryIn, c: Ctr):
    try:
        c.categories.upsert(_category(body, category_id))
    except NotFound as exc:
        raise HTTPException(404, str(exc))
    except Conflict as exc:
        raise HTTPException(409, str(exc))
    return {"ok": True}


@router.delete("/{category_id}")
def delete_category(category_id: int, c: Ctr):
    c.categories.delete(category_id)
    return {"ok": True}


@router.post("/reset-colors")
def reset_colors(c: Ctr):
    return {"updated": c.categories.reset_default_colors()}


# ── Keyword rules ──────────────────────────────────────────────────────────────

@router.get("/rules")
def list_rules(c: Ctr):
    return [_rule_out(r) for r in c.categories.rules()]


@router.post("/rules", status_code=201)
def create_rule(body: KeywordRuleIn, c: Ctr):
    return _rule_out(c.categories.upsert_rule(_rule(body, c)))


@router.put("/rules/{rule_id}")
def update_rule(rule_id: int, body: KeywordRuleIn, c: Ctr):
    c.categories.upsert_rule(_rule(body, c, rule_id))
    return {"ok": True}


@router.delete("/rules/{rule_id}")
def delete_rule(rule_id: int, c: Ctr):
    c.categories.delete_rule(rule_id)
    return {"ok": True}


@router.post("/rules/reapply")
def reapply_rules(c: Ctr):
    return {"updated": recategorise_all(c.transactions, c.categories.rules())}


@router.post("/rules/seed-defaults")
def seed_default_rules(c: Ctr):
    inserted, skipped = c.categories.seed_default_rules()
    return {"inserted": inserted, "skipped": skipped}
