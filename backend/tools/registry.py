"""One registry for the assistant tools: each tool is declared once and both
the in-app chat (LiteLLM function schemas) and the MCP server are generated
from it. Handlers take the Container and the arguments dict and return a dict; JSON encoding
happens at each edge."""
from __future__ import annotations

import inspect
import json
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from backend.container import Container

REQUIRED = inspect.Parameter.empty


@dataclass(frozen=True)
class Param:
    name: str
    type: str                          # JSON Schema type for the chat schema
    description: str | None = None
    required: bool = False             # required in the chat schema
    enum: tuple[str, ...] | None = None
    items: dict | None = None
    # MCP signature: Python annotation and default (REQUIRED = no default).
    annotation: Any = None
    default: Any = REQUIRED


@dataclass(frozen=True)
class Tool:
    name: str
    description: str                   # what the chat model reads
    handler: Callable[[Container, dict], dict]
    params: tuple[Param, ...] = field(default_factory=tuple)
    mcp_description: str | None = None


def chat_schema(tool: Tool) -> dict:
    properties = {}
    for p in tool.params:
        prop: dict[str, Any] = {"type": p.type}
        if p.items is not None:
            prop["items"] = p.items
        if p.enum is not None:
            prop["enum"] = list(p.enum)
        if p.description is not None:
            prop["description"] = p.description
        properties[p.name] = prop
    return {"type": "function", "function": {
        "name": tool.name, "description": tool.description,
        "parameters": {"type": "object", "properties": properties,
                       "required": [p.name for p in tool.params if p.required]},
    }}


def run_for_chat(tools: dict[str, Tool], c: Container, name: str, inputs: dict) -> str:
    """The tool result as the chat model sees it: JSON, errors included."""
    tool = tools.get(name)
    if tool is None:
        return json.dumps({"error": f"Unknown tool: {name}"})
    try:
        return json.dumps(tool.handler(c, inputs), default=str)
    except Exception as e:
        return json.dumps({"error": str(e)})


def mcp_function(tool: Tool, container: Callable[[], Container]) -> Callable[..., dict]:
    """A function whose signature FastMCP turns into the tool's input schema."""
    def fn(**kwargs) -> dict:
        return tool.handler(container(), kwargs)
    fn.__name__ = tool.name
    fn.__doc__ = tool.mcp_description or tool.description
    params = [inspect.Parameter(p.name, inspect.Parameter.POSITIONAL_OR_KEYWORD, default=p.default,
                                annotation=p.annotation) for p in tool.params]
    fn.__signature__ = inspect.Signature(params, return_annotation=dict)   # type: ignore[attr-defined]
    fn.__annotations__ = {**{p.name: p.annotation for p in tool.params}, "return": dict}
    return fn
