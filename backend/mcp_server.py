"""MCP server for querying and safely updating Money Manager data.

Run with:
    python -m backend.mcp_server

Clients usually launch it over stdio and can set DB_PATH to point at a
specific finances.db file. The tools are the same as the in-app chat's
(backend/tools/catalog.py).
"""
from __future__ import annotations

from mcp.server.fastmcp import FastMCP

from backend import database as db
from backend.config import Settings
from backend.container import Container
from backend.tools.catalog import TOOLS
from backend.tools.registry import mcp_function

_container: Container | None = None


def container() -> Container:
    """Built on the first tool call, so importing this module opens no database."""
    global _container
    if _container is None:
        _container = Container(Settings.from_env())
        db.configure(_container)
    return _container


mcp = FastMCP("money-manager")
for _tool in TOOLS:
    mcp.add_tool(mcp_function(_tool, container), name=_tool.name, description=_tool.mcp_description or _tool.description)


if __name__ == "__main__":
    mcp.run()
