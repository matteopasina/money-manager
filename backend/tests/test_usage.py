"""Local usage monitoring: validation/redaction, retention, toggle, summary, privacy walls."""
import json
import re
from pathlib import Path

import pytest

from backend.tools import finance as finance_tools
from backend.services import usage as usage_tools

FRONTEND_SRC = Path(__file__).resolve().parents[2] / "frontend" / "src"


def ev(**kw):
    base = {"kind": "page_view", "page": "/dashboard", "session": "abcdef0123456789"}
    base.update(kw)
    return base


def rows(tmp_db):
    from backend import database as db
    with db.get_connection() as conn:
        return [dict(r) for r in conn.execute("SELECT * FROM ui_events ORDER BY id")]


def test_page_is_reduced_to_path_and_ids(tmp_db):
    assert usage_tools.normalize_page("/transactions?q=SUPERMERCATO&amount=42") == "/transactions"
    assert usage_tools.normalize_page("/wealth/accounts#top") == "/wealth/accounts"
    assert usage_tools.normalize_page("/accounts/123/") == "/accounts/:id"
    # Coordinates or free text can't survive the path pattern.
    assert usage_tools.normalize_page("/movements/45.46,9.19") is None
    assert usage_tools.normalize_page("/cerca/pagamento affitto") is None
    assert usage_tools.normalize_page("https://example.com/") is None


@pytest.mark.parametrize("target", [
    "Conto Demo",              # free text / account name
    "spesa-1234",              # looks like an amount
    "stale.save 42.10",        # amount with spaces
    "45.4642,9.19",            # coordinate
    "x" * 60,                  # too long
    "",
])
def test_private_targets_are_dropped(tmp_db, target):
    assert usage_tools.sanitize_event(ev(kind="action", target=target)) is None


def test_unknown_fields_and_kinds_never_stored(tmp_db):
    result = usage_tools.record_events(_c(), [
        ev(kind="action", target="stale.save", amount=1491.5, description="AFFITTO", lat=45.46, query="?q=x"),
        ev(kind="keystroke", target="a"),
        {"kind": "page_view", "page": "not-a-path"},
        "garbage",
    ])
    assert result == {"accepted": 1, "dropped": 3, "enabled": True}
    stored = rows(tmp_db)
    assert len(stored) == 1
    flat = json.dumps(stored)
    for secret in ("1491", "AFFITTO", "45.46", "?q="):
        assert secret not in flat


def test_env_viewport_is_rounded_and_theme_validated(tmp_db):
    e = usage_tools.sanitize_event(ev(kind="env", vw=377, vh=813, theme="synthwave/dark"))
    assert (e["vw"], e["vh"], e["theme"]) == (380, 810, "synthwave/dark")
    assert usage_tools.sanitize_event(ev(kind="env", theme="<script>"))["theme"] is None


def test_errors_keep_only_kind_source_and_status(tmp_db):
    e = usage_tools.sanitize_event(ev(kind="error", target="typeerror", source="window", status=500,
                                      message="Cannot read amount 1491 of Conto Demo"))
    assert (e["target"], e["ref"], e["status"]) == ("typeerror", "window", 500)
    assert "message" not in e


def test_retention_deletes_events_older_than_180_days(tmp_db):
    from backend import database as db
    with db.get_connection() as conn:
        conn.execute("INSERT INTO ui_events (ts, kind, page) VALUES ('2000-01-01T00:00:00+00:00', 'page_view', '/budgets')")
    usage_tools.record_events(_c(), [ev()])
    assert [r["page"] for r in rows(tmp_db)] == ["/dashboard"]


def test_disabled_setting_stops_collection(client):
    client.put("/api/settings/usage_tracking_enabled", json={"value": "false"})
    r = client.post("/api/usage/events", json={"events": [ev()]})
    assert r.json() == {"accepted": 0, "dropped": 0, "enabled": False}
    assert client.get("/api/usage/summary").json()["events"] == 0


def test_summary_and_clear_through_api(client):
    session = "0123456789abcdef"
    events = [
        ev(session=session, page="/dashboard"),
        ev(session=session, page="/wealth/accounts", ref="/dashboard"),
        ev(session=session, kind="action", page="/wealth/accounts", target="stale.save"),
        ev(session=session, kind="form_start", page="/budgets", target="budget"),
        ev(session=session, kind="form_abandon", page="/budgets", target="budget", duration_ms=8000),
        ev(session=session, page="/budgets", ref="/wealth/accounts"),
        ev(session=session, kind="page_leave", page="/budgets", duration_ms=30000),
        ev(session=session, kind="error", page="/budgets", target="typeerror", source="window"),
        ev(session=session, kind="env", vw=375, vh=812, theme="editorial/dark"),
    ]
    assert client.post("/api/usage/events", json={"events": events}).json()["accepted"] == 9
    s = client.get("/api/usage/summary?days=30").json()
    pages = {p["page"]: p for p in s["pages"]}
    assert pages["/budgets"]["views"] == 1 and pages["/budgets"]["avg_seconds"] == 30
    assert "Importa" in s["never_visited"]
    assert next(a for a in s["actions"] if a["action"] == "stale.save")["count"] == 1
    assert s["forms"][0] == {"form": "budget", "label": "Nuovo/modifica budget", "started": 1, "submitted": 0, "abandoned": 1}
    assert s["paths"][0]["steps"] == ["Il tuo quadro", "Patrimonio · Conti e saldi", "Budget"]
    assert s["error_total"] == 1 and s["viewports"][0]["bucket"] == "telefono (<768)"
    md = client.get("/api/usage/summary.md").text
    assert md.startswith("# Fuoco — riepilogo di utilizzo") and "Il tuo quadro" in md
    assert client.delete("/api/usage/events").json()["deleted"] == 9
    assert client.get("/api/usage/summary").json()["events"] == 0


def test_batch_size_is_capped(client):
    r = client.post("/api/usage/events", json={"events": [ev()] * (usage_tools.MAX_BATCH + 1)})
    assert r.status_code == 422


def test_ui_events_hidden_from_sql_tools(tmp_db):
    usage_tools.record_events(_c(), [ev()])
    schema = finance_tools.get_schema(_c(), {})
    assert "ui_events" not in {t["name"] for t in schema["tables"]}
    for q in ("SELECT * FROM ui_events", "WITH x AS (SELECT page FROM UI_EVENTS) SELECT * FROM x"):
        assert "not accessible" in finance_tools.run_sql(_c(), {"query": q})["error"]


def test_no_chat_or_mcp_tool_reads_usage():
    backend = Path(__file__).resolve().parents[1]
    for name in ("routers/chat.py", "mcp_server.py", "tools/finance.py", "tools/writes.py", "services/movements/tools.py",
                 "tools/catalog.py", "tools/registry.py"):
        source = (backend / name).read_text()
        assert not re.search(r"(from|join)\s+ui_events", source, re.I) and "usage_tools" not in source, name


def test_frontend_track_ids_are_in_the_catalog():
    """Every data-track / data-track-form id in the frontend exists in the backend catalog."""
    actions, forms = set(), set()
    for path in FRONTEND_SRC.rglob("*.tsx"):
        if "__tests__" in path.parts:
            continue
        text = path.read_text()
        actions |= set(re.findall(r'data-track="([^"]+)"', text))
        actions |= set(re.findall(r"trackAction\('([^']+)'", text))
        forms |= set(re.findall(r'data-track-form="([^"]+)"', text))
    assert actions, "no data-track attributes found"
    assert actions <= set(usage_tools.ACTIONS), actions - set(usage_tools.ACTIONS)
    assert forms <= set(usage_tools.FORMS), forms - set(usage_tools.FORMS)


def _c():
    from backend import database as db
    return db.container()
