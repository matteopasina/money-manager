"""Chat and MCP tools on the demo DB. The chat loop is driven by a fake LLM
that calls every tool; the exact tool-result strings the model would see are
snapshotted, and MCP must return the same data for the same calls."""
import asyncio
import json
from types import SimpleNamespace

import pytest

BLOCKED = ["app_settings", "movement_segments", "movement_visits", "movement_days",
           "movement_places", "movement_homes", "ui_events"]

# (tool, arguments) in call order. Write tools run last so reads see the demo data.
CASES = [
    ("get_net_worth_summary", {}),
    ("get_account_balances", {}),
    ("get_spending_by_category", {}),
    ("get_spending_by_category", {"months": 1}),
    ("get_spending_by_category", {"months": 12}),
    ("get_monthly_cash_flow", {}),
    ("get_monthly_cash_flow", {"months": 2}),
    ("get_recent_transactions", {}),
    ("get_recent_transactions", {"limit": 3}),
    ("get_recent_transactions", {"limit": 5, "category": "food"}),
    ("get_recent_transactions", {"limit": 5, "account": "carta"}),
    ("get_recent_transactions", {"limit": 5, "category": "Groceries", "account": "conto"}),
    ("get_net_worth_trend", {}),
    ("get_net_worth_trend", {"months": 3}),
    ("get_schema", {}),
    ("run_sql", {"query": "SELECT name, currency FROM accounts ORDER BY id"}),
    ("run_sql", {"query": "with t as (select category, count(*) n from transactions group by category) "
                          "select * from t order by n desc, category limit 3;"}),
    ("run_sql", {"query": "SELECT id FROM transactions ORDER BY id"}),
    ("run_sql", {"query": ""}),
    ("run_sql", {"query": "SELECT 1; SELECT 2"}),
    ("run_sql", {"query": "DELETE FROM transactions"}),
    ("run_sql", {"query": "PRAGMA table_info(accounts)"}),
    ("run_sql", {"query": "SELECT * FROM no_such_table"}),
    *[("run_sql", {"query": f"SELECT * FROM {t}"}) for t in BLOCKED],
    ("run_sql", {"query": "SELECT key FROM main.APP_SETTINGS"}),
    ("get_movement_summary", {}),
    ("get_movement_summary", {"level": "city", "limit": 2}),
    ("get_movement_summary", {"level": "region", "date_from": "2026-09-01", "date_to": "2026-10-31",
                              "modes": ["flying"]}),
    ("get_movement_summary", {"level": "city", "category": "Food"}),
    ("get_movement_summary", {"level": "place"}),
    ("get_trips", {}),
    ("get_trips", {"date_from": "2026-10-01", "limit": 1}),
    ("get_movement_highlights", {}),
    ("get_movement_highlights", {"date_from": "2026-09-01", "date_to": "2026-09-30"}),
    ("get_fuel_report", {}),
    ("get_fuel_report", {"year": 2025, "exclude_flags": False}),
    ("get_trip_flag_suggestions", {}),
    ("preview_reapply_keyword_rules", {}),
    ("preview_reapply_keyword_rules", {"limit": 1}),
    ("create_category", {"name": "Animali", "color": "#112233", "is_income": False}),
    ("create_category", {"name": "animali"}),
    ("create_category", {"name": " "}),
    ("create_category", {"name": "Colore", "color": "red"}),
    ("create_keyword_rule", {"keyword": "TRATTORIA FINTA", "category_name": "food", "match_field": "description", "priority": 3}),
    ("create_keyword_rule", {"keyword": "trattoria finta", "category_name": "Food", "match_field": "description"}),
    ("create_keyword_rule", {"keyword": "", "category_name": "Food"}),
    ("create_keyword_rule", {"keyword": "x", "category_name": "Missing"}),
    ("create_keyword_rule", {"keyword": "x", "category_name": "Food", "match_field": "both"}),
    ("update_transaction_category", {"transaction_id": 9, "category_name": "Animali"}),
    ("update_transaction_category", {"transaction_id": 99999, "category_name": "Food"}),
    ("update_transaction_category", {"transaction_id": 9, "category_name": "Missing"}),
    ("create_budget", {"category_name": "animali", "monthly_amount": 25, "rollover": True}),
    ("create_budget", {"category_name": "Animali", "monthly_amount": 30}),
    ("create_budget", {"category_name": "__total__", "monthly_amount": 3000}),
    ("create_budget", {"category_name": "Income", "monthly_amount": 30}),
    ("create_budget", {"category_name": "Missing", "monthly_amount": 30}),
    ("create_budget", {"category_name": "Bills", "monthly_amount": 0}),
    ("create_keyword_rule", {"keyword": "bar demo", "category_name": "Entertainment", "priority": 1}),
    ("preview_reapply_keyword_rules", {"limit": 2}),
    ("reapply_keyword_rules", {}),
    ("reapply_keyword_rules", {"confirm": True}),
    ("preview_reapply_keyword_rules", {}),
]

# Chat-only cases: the model can send anything; MCP validates arguments itself.
CHAT_ONLY = [
    ("no_such_tool", {}),
    ("get_spending_by_category", {"months": "many"}),
    ("update_transaction_category", {"transaction_id": "abc", "category_name": "Food"}),
    ("create_budget", {"category_name": "Bills", "monthly_amount": "lots"}),
    ("get_movement_summary", {"level": "street"}),
    ("get_trips", {"limit": "x"}),
    # Chat demands a literal true; MCP's argument validation coerces "yes" → True.
    ("reapply_keyword_rules", {"confirm": "yes"}),
]


def _tool_call(i, name, args):
    return SimpleNamespace(id=f"call_{i}", type="function",
                           function=SimpleNamespace(name=name, arguments=json.dumps(args)))


def _completion(content=None, tool_calls=None):
    finish = "tool_calls" if tool_calls else "stop"
    msg = SimpleNamespace(content=content, tool_calls=tool_calls)
    return SimpleNamespace(choices=[SimpleNamespace(finish_reason=finish, message=msg)])


class FakeLLM:
    def __init__(self, script):
        self.script = list(script)
        self.requests = []

    def __call__(self, **kwargs):
        self.requests.append(json.loads(json.dumps(kwargs, default=str)))
        step = self.script.pop(0) if len(self.script) > 1 else self.script[0]
        if isinstance(step, Exception):
            raise step
        return step


@pytest.fixture
def fake_llm(monkeypatch):
    import litellm

    def install(script):
        llm = FakeLLM(script)
        monkeypatch.setattr(litellm, "completion", llm)
        return llm
    return install


def _chat_results(api, fake_llm, cases):
    calls = [_tool_call(i, name, args) for i, (name, args) in enumerate(cases)]
    llm = fake_llm([_completion(tool_calls=calls), _completion(content="Fatto.")])
    r = api.post("/api/chat", json={"messages": [{"role": "user", "content": "Mostrami tutto"}], "model": "demo/model"})
    assert r.status_code == 200, r.text
    tool_messages = [m for m in r.json()["messages"] if m["role"] == "tool"]
    assert [m["tool_call_id"] for m in tool_messages] == [f"call_{i}" for i in range(len(cases))]
    return r.json(), llm, [m["content"] for m in tool_messages]


def test_chat_tools(api, fake_llm, snapshot):
    body, llm, contents = _chat_results(api, fake_llm, CASES + CHAT_ONLY)
    first, second = llm.requests
    assert first["tools"] == second["tools"]
    snapshot.check("chat_tool_schemas", first["tools"])
    snapshot.check("chat_request", {k: v for k, v in first.items() if k not in {"tools"}})
    snapshot.check("chat_reply", {"reply": body["reply"], "n_messages": len(body["messages"])})
    snapshot.check("chat_tool_results", [
        {"tool": name, "args": args, "content": content}
        for (name, args), content in zip(CASES + CHAT_ONLY, contents)])


def _mcp_call(name, args):
    from backend import mcp_server
    blocks = asyncio.run(mcp_server.mcp.call_tool(name, args))
    if isinstance(blocks, tuple):        # newer SDKs: (content, structured)
        blocks = blocks[0]
    assert len(blocks) == 1 and blocks[0].type == "text"
    return json.loads(blocks[0].text)


def test_mcp_tools_match_chat(api, fake_llm, demo_template, tmp_path, monkeypatch, snapshot):
    import shutil
    from backend import database as db
    _, _, contents = _chat_results(api, fake_llm, CASES)
    chat = [json.loads(c) for c in contents]
    fresh = str(tmp_path / "mcp.db")
    shutil.copy(demo_template, fresh)
    from conftest import use_database
    use_database(monkeypatch, fresh)
    mcp = [_mcp_call(name, args) for name, args in CASES]
    mismatches = [(i, CASES[i][0]) for i, (a, b) in enumerate(zip(chat, mcp)) if a != b]
    assert not mismatches, mismatches


def test_mcp_tool_listing(snapshot, frozen):
    from backend import mcp_server
    tools = asyncio.run(mcp_server.mcp.list_tools())
    snapshot.check("mcp_tools", [t.model_dump(mode="json", exclude_none=True) for t in tools])


def test_chat_edge_cases(api, fake_llm, snapshot):
    out = {}
    llm = fake_llm([RuntimeError("provider down")])
    r = api.post("/api/chat", json={"messages": [], "model": "demo/model"})
    out["provider_error"] = {"status": r.status_code, "body": r.json()}
    llm = fake_llm([_completion(tool_calls=[_tool_call(0, "get_account_balances", {})])])
    r = api.post("/api/chat", json={"messages": [{"role": "user", "content": "loop"}], "model": "demo/model"})
    out["ran_out_of_rounds"] = {"status": r.status_code, "body": r.json(), "llm_calls": len(llm.requests)}
    api.put("/api/settings/llm_api_key", json={"value": "test-not-a-real-key"})
    llm = fake_llm([_completion(content=None)])
    r = api.post("/api/chat", json={"messages": [{"role": "user", "content": "ciao"}], "model": "openai/gpt-6-luna",
                                    "page_context": "Pagina: Budget (dati di prova)"})
    req = llm.requests[0]
    out["luna_with_key_and_context"] = {
        "status": r.status_code, "body": r.json(),
        "kwargs": sorted(req), "reasoning_effort": req.get("reasoning_effort"),
        "allowed_openai_params": req.get("allowed_openai_params"),
        "api_key_sent": req.get("api_key") == "test-not-a-real-key",
        "system": req["messages"][0]["content"],
    }
    r = api.post("/api/chat", json={"messages": [], "model": "x", "api_key": "ignored"})
    out["client_api_key_ignored"] = {"status": r.status_code, "api_key_sent": fake_llm and llm.requests[-1].get("api_key")}
    r = api.post("/api/chat", json={"model": "x"})
    out["missing_messages"] = {"status": r.status_code, "body": r.json()}
    snapshot.check("chat_edge_cases", out)


def test_ai_insights(api, fake_llm, snapshot):
    """With a model configured the dashboard asks the LLM, sending tool outputs as context."""
    payload = {"insights": [
        {"title": "Spesa stabile", "body": "Nessuna variazione rilevante.", "severity": "good",
         "action_label": "Approfondisci", "action_prompt": "Spiega la mia spesa"},
        {"title": "Solo titolo", "body": "Corpo"}] + [{"title": f"Extra {i}", "body": "x"} for i in range(5)]}
    llm = fake_llm([_completion(content=json.dumps(payload))])
    r = api.get("/api/assistant/insights")
    req = llm.requests[0]
    out = {"ai": r.json(), "request": {"model": req["model"], "response_format": req["response_format"],
                                       "system": req["messages"][0]["content"],
                                       "context": json.loads(req["messages"][1]["content"])}}
    fake_llm([_completion(content="not json")])
    out["bad_json_falls_back"] = api.get("/api/assistant/insights").json()
    fake_llm([_completion(content=json.dumps({"insights": [{"title": "x", "body": "y", "severity": "loud"}]}))])
    out["invalid_severity_falls_back"] = api.get("/api/assistant/insights").json()["insights"][0]["title"]
    api.put("/api/settings/llm_model", json={"value": ""})
    out["no_model"] = api.get("/api/assistant/insights").json()
    snapshot.check("ai_insights", out)
