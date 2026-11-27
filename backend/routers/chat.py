"""
AI Chat endpoint — stateless.
The client sends the full message history; the server runs the LiteLLM
tool-calling loop and returns the assistant reply + updated history.
"""
import json

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from backend.routers.deps import Ctr
from backend.tools import catalog
from backend.tools.registry import chat_schema, run_for_chat

router = APIRouter(prefix="/api/chat", tags=["chat"])

TOOLS = [chat_schema(tool) for tool in catalog.TOOLS]


class ChatRequest(BaseModel):
    messages: list[dict]   # full OpenAI-format history (no system message)
    model: str
    page_context: str = ""  # current page data injected by the frontend
    # api_key is read from app_settings (llm_api_key) — not accepted from the client


@router.post("")
def chat(body: ChatRequest, c: Ctr):
    try:
        import litellm
        litellm.suppress_debug_info = True
    except ImportError:
        raise HTTPException(500, "litellm not installed. Run: pip install litellm") from None

    api_key = c.app_settings.get("llm_api_key", "")

    system = (
        f"You are a personal finance assistant. Today is {c.clock.local_now().strftime('%Y-%m-%d')}. "
        "You have tools to query the user's financial data. Always call a tool to fetch data before answering. "
        "Prefer the specific tools (net worth, balances, spending, cash flow, transactions, trend) for common "
        "questions. For anything they don't cover, use run_sql with a read-only SELECT — call get_schema first "
        "if you're unsure of the exact table or column names. "
        "Some tools can write data. Never call a WRITE tool unless the user explicitly asks you to make that "
        "change or has approved a specific proposed change. For bulk recategorization, always preview first. "
        "Be concise: 1-3 short paragraphs or a bullet list. Use the base currency symbol for amounts."
    )
    if body.page_context:
        system += f"\n\nThe user is currently viewing this page data:\n{body.page_context}"
    messages = [{"role": "system", "content": system}] + body.messages

    for _ in range(8):
        kwargs: dict = {"model": body.model, "messages": messages, "tools": TOOLS, "tool_choice": "auto"}
        # Luna models default to reasoning_effort="medium", but OpenAI's Chat
        # Completions endpoint does not support function tools with reasoning
        # enabled for these models. Keep this compatibility override scoped to
        # Luna; LiteLLM's Responses API supports reasoning with tools.
        if body.model.rsplit("/", 1)[-1] in {"gpt-5.6-luna", "gpt-6-luna"}:
            kwargs["reasoning_effort"] = "none"
            # Older LiteLLM metadata omits reasoning_effort for GPT-6 Luna
            # and tool_choice for GPT-5.6 Luna. Keep both explicit tool-loop
            # parameters through validation rather than dropping them globally.
            kwargs["allowed_openai_params"] = ["reasoning_effort", "tool_choice"]
        if api_key:
            kwargs["api_key"] = api_key

        try:
            response = litellm.completion(**kwargs)
        except Exception as e:
            raise HTTPException(status_code=502, detail=str(e)) from e
        choice = response.choices[0]
        msg = choice.message

        if choice.finish_reason == "tool_calls" or msg.tool_calls:
            tool_call_dicts = [
                {"id": tc.id, "type": "function",
                 "function": {"name": tc.function.name, "arguments": tc.function.arguments}}
                for tc in msg.tool_calls
            ]
            messages.append({"role": "assistant", "content": msg.content, "tool_calls": tool_call_dicts})
            for tc in msg.tool_calls:
                result = run_for_chat(catalog.BY_NAME, c, tc.function.name, json.loads(tc.function.arguments or "{}"))
                messages.append({"role": "tool", "tool_call_id": tc.id, "content": result})
        else:
            answer = msg.content or ""
            updated_history = messages[1:]  # drop system
            return {"reply": answer, "messages": updated_history}

    return {"reply": "Sorry, I ran out of tool rounds.", "messages": body.messages}
