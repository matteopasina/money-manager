"""LlmClient for Workers: OpenAI-compatible chat completions over HttpClient.

LiteLLM does not fit in a Worker bundle, so the `llm_model` setting is read the
way LiteLLM reads it ("provider/model", or a bare OpenAI/Anthropic model name)
and sent to that provider's OpenAI-compatible endpoint. Responses come back as
attribute objects shaped like LiteLLM's (choices[0].message.content/tool_calls).
"""
from __future__ import annotations

from types import SimpleNamespace
from typing import Any

from backend.ports import HttpClient, TransportError

# provider prefix → OpenAI-compatible base URL
PROVIDERS = {
    "openai": "https://api.openai.com/v1",
    "anthropic": "https://api.anthropic.com/v1",
    "gemini": "https://generativelanguage.googleapis.com/v1beta/openai",
    "mistral": "https://api.mistral.ai/v1",
    "groq": "https://api.groq.com/openai/v1",
    "deepseek": "https://api.deepseek.com/v1",
    "openrouter": "https://openrouter.ai/api/v1",
    "xai": "https://api.x.ai/v1",
}
# LiteLLM-only arguments, not part of the OpenAI request body
_LITELLM_ONLY = {"api_key", "api_base", "allowed_openai_params", "drop_params", "num_retries"}


class LlmError(Exception):
    pass


def route(model: str) -> tuple[str, str]:
    """(base_url, model name the provider expects)."""
    provider, _, name = model.partition("/")
    if name and provider in PROVIDERS:
        return PROVIDERS[provider], name
    if model.startswith("claude"):
        return PROVIDERS["anthropic"], model
    return PROVIDERS["openai"], model


def _attrs(value: Any) -> Any:
    if isinstance(value, dict):
        return SimpleNamespace(**{k: _attrs(v) for k, v in value.items()})
    if isinstance(value, list):
        return [_attrs(v) for v in value]
    return value


class HttpLlmClient:
    def __init__(self, http: HttpClient, timeout: float = 60):
        self.http = http
        self.timeout = timeout

    def ensure_available(self) -> None:
        return None

    def complete(self, **kwargs: Any) -> Any:
        if not kwargs.get("api_key"):
            # No provider key in the Worker's environment either: fail before
            # sending the finance context anywhere.
            raise LlmError("Set the LLM API key in Settings first")
        base, name = route(kwargs["model"])
        body = {k: v for k, v in kwargs.items() if k not in _LITELLM_ONLY} | {"model": name}
        headers = {"Content-Type": "application/json"}
        if kwargs.get("api_key"):
            headers["Authorization"] = f"Bearer {kwargs['api_key']}"
        try:
            response = self.http.post(f"{kwargs.get('api_base') or base}/chat/completions", headers=headers,
                                      json=body, timeout=self.timeout)
        except TransportError as exc:
            raise LlmError(f"LLM provider unreachable: {exc}") from None
        if not response.is_success:
            try:
                detail = response.json().get("error", {})
                message = detail.get("message") if isinstance(detail, dict) else str(detail)
            except Exception:
                message = None
            raise LlmError(f"LLM provider returned {response.status_code}: {message or 'error'}")
        data = response.json()
        for choice in data.get("choices", []):
            choice.setdefault("finish_reason", None)
            message = choice.setdefault("message", {})
            message.setdefault("content", None)
            message["tool_calls"] = message.get("tool_calls") or None
        return _attrs(data)
