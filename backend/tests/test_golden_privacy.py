"""Privacy regressions the refactor must keep:
- no coordinates in any chat or MCP tool output;
- no secret value in GET /api/settings, and secrets encrypted at rest;
- /api/movements query strings stay out of the access log.
(ui_events redaction is pinned by test_usage.py.)"""
import asyncio
import json
import logging
import re
import sqlite3

import pytest

from test_golden_tools import CASES, CHAT_ONLY, _chat_results, fake_llm  # noqa: F401  (fixture)

def _demo_coordinates(path) -> set[str]:
    conn = sqlite3.connect(path)
    values = set()
    for sql in ("SELECT lat, lon FROM movement_visits", "SELECT start_lat, start_lon FROM movement_segments",
                "SELECT end_lat, end_lon FROM movement_segments", "SELECT lat, lon FROM movement_days"):
        for lat, lon in conn.execute(sql):
            values.add(f"{lat}"), values.add(f"{lon}")
    conn.close()
    return {v for v in values if "." in v and len(v.split(".")[1]) >= 2}


def _coordinate_fields(obj, out=None):
    """Paths of fields that carry coordinates: lat/lon/coords/bbox anywhere, and
    from/to when they hold numbers (as names of cities they are fine)."""
    out = [] if out is None else out
    if isinstance(obj, dict):
        for k, v in obj.items():
            numeric = isinstance(v, (int, float)) or (isinstance(v, list) and v and not isinstance(v[0], str))
            if k in {"lat", "lon", "coords", "bbox"} or (k in {"from", "to"} and numeric):
                out.append(k)
            _coordinate_fields(v, out)
    elif isinstance(obj, list):
        for v in obj:
            _coordinate_fields(v, out)
    return out


MOVEMENT_TOOLS = {"get_movement_summary", "get_trips", "get_movement_highlights", "get_fuel_report",
                  "get_trip_flag_suggestions", "run_sql", "get_schema"}


def test_no_coordinates_in_chat_tool_output(api, fake_llm, demo_db):  # noqa: F811
    coords = _demo_coordinates(demo_db)
    assert coords, "demo data should contain movement coordinates"
    assert _coordinate_fields(api.get("/api/movements/map?zoom=12").json()), "the checker must see raw API coordinates"
    _, _, contents = _chat_results(api, fake_llm, CASES + CHAT_ONLY)
    for (name, _args), content in zip(CASES + CHAT_ONLY, contents):
        if name not in MOVEMENT_TOOLS:
            continue
        data = json.loads(content)
        assert not _coordinate_fields(data), name
        assert not re.search(r'"key": "(place|cell):', content), name
        for value in coords:
            assert not re.search(rf"(?<![\d.]){re.escape(value)}(?!\d)", content), (name, value)


def test_no_coordinates_in_mcp_output(demo_db, frozen):
    from backend import mcp_server
    coords = _demo_coordinates(demo_db)
    for name, args in CASES:
        if name not in MOVEMENT_TOOLS:
            continue
        blocks = asyncio.run(mcp_server.mcp.call_tool(name, args))
        if isinstance(blocks, tuple):
            blocks = blocks[0]
        text = blocks[0].text
        assert not _coordinate_fields(json.loads(text)), name
        for value in coords:
            assert not re.search(rf"(?<![\d.]){re.escape(value)}(?!\d)", text), (name, value)


SECRETS = {
    "enablebanking_private_key": "-----BEGIN PRIVATE KEY-----test-only-----END PRIVATE KEY-----",
    "binance_api_secret": "test-binance-secret-value",
    "ib_token": "test-ib-token-value",
    "llm_api_key": "test-llm-key-value",
}


def test_secrets_never_returned_and_encrypted_at_rest(api, demo_db):
    for key, value in SECRETS.items():
        assert api.put(f"/api/settings/{key}", json={"value": value}).status_code == 200
    body = api.get("/api/settings")
    for key, value in SECRETS.items():
        assert body.json()[key] == "__secret__"
        assert value not in body.text
    stored = dict(sqlite3.connect(demo_db).execute("SELECT key, value FROM app_settings"))
    for key, value in SECRETS.items():
        assert stored[key].startswith("enc:") and value not in stored[key]
    raw = open(demo_db, "rb").read()
    for value in SECRETS.values():
        assert value.encode() not in raw


def test_secret_lost_key_reads_as_unset(api, demo_db, monkeypatch):
    from backend import database as db
    api.put("/api/settings/llm_api_key", json={"value": "test-llm-key-value"})
    from cryptography.fernet import Fernet
    monkeypatch.setattr(db.container().secrets, "_fernet", Fernet(Fernet.generate_key()))
    assert db.get_setting("llm_api_key") == ""


def test_plaintext_secrets_are_encrypted_on_startup(tmp_db):
    from backend import database as db
    conn = sqlite3.connect(tmp_db)
    conn.execute("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('ib_token', 'test-legacy-plain')")
    conn.commit()
    db.init_db()
    stored = conn.execute("SELECT value FROM app_settings WHERE key = 'ib_token'").fetchone()[0]
    assert stored.startswith("enc:") and db.get_setting("ib_token") == "test-legacy-plain"


@pytest.mark.parametrize("path, expected", [
    ("/api/movements/map?bbox=9.1,45.4,9.3,45.5&zoom=12", "/api/movements/map"),
    ("/api/movements/detail?key=place:45.460,9.190", "/api/movements/detail"),
    ("/api/movements", "/api/movements"),
    ("/api/budgets?month=2026-11", "/api/budgets?month=2026-11"),
])
def test_movement_query_strings_redacted_from_access_log(path, expected):
    from backend import main  # noqa: F401  (installs the filter)
    logger = logging.getLogger("uvicorn.access")
    record = logging.LogRecord("uvicorn.access", logging.INFO, __file__, 1,
                               '%s - "%s %s HTTP/%s" %d', ("127.0.0.1:1", "GET", path, "1.1", 200), None)
    assert all(f.filter(record) for f in logger.filters)
    assert record.args[2] == expected
    if path.startswith("/api/movements"):
        assert "?" not in record.getMessage() and "45." not in record.getMessage()
