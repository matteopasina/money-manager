/** MCP (Model Context Protocol) over JSON-RPC: the assistant tools for outside
 * AI clients. The same handler serves Streamable HTTP (POST /api/mcp, on the
 * Worker and the local server) and stdio (the local `npm run mcp`). Tool
 * output never carries coordinates (see services/movements/tools.ts). */
import type { Container } from "./context";
import { MCP_TOOLS } from "./data/mcpTools";
import { pyDumps } from "./py";
import { HANDLERS } from "./tools/catalog";

const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const VERSION = "1.0.0";

interface Rpc {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, any>;
}

type Prop = { type?: string; default?: unknown; anyOf?: { type: string }[] };

/** Defaults filled in and lax coercion ("3" → 3, "yes" → true), as the MCP server always validated arguments. */
function argumentsFor(name: string, given: Record<string, unknown>): Record<string, unknown> {
  const schema = MCP_TOOLS.find((t) => t.name === name)!.inputSchema as { properties?: Record<string, Prop>; required?: readonly string[] };
  const out: Record<string, unknown> = {};
  for (const [key, prop] of Object.entries(schema.properties ?? {})) {
    if (key in given) out[key] = coerce(prop, given[key], key);
    else if ("default" in prop) out[key] = prop.default;
    else if (schema.required?.includes(key)) throw new McpError(-32602, `Missing required argument: ${key}`);
  }
  return out;
}

function coerce(prop: Prop, v: unknown, key: string): unknown {
  const bad = () => new McpError(-32602, `Invalid value for ${key}`);
  if (prop.type === "integer") {
    if (typeof v === "number" && Number.isInteger(v)) return v;
    if (typeof v === "string" && /^\s*[-+]?\d+\s*$/.test(v)) return Number(v);
    throw bad();
  }
  if (prop.type === "number") {
    if (typeof v === "number") return v;
    if (typeof v === "string" && v.trim() !== "" && !Number.isNaN(Number(v))) return Number(v);
    throw bad();
  }
  if (prop.type === "boolean") {
    if (typeof v === "boolean") return v;
    if (typeof v === "string" && /^(1|on|t|true|y|yes)$/i.test(v)) return true;
    if (typeof v === "string" && /^(0|off|f|false|n|no)$/i.test(v)) return false;
    if (v === 0 || v === 1) return v === 1;
    throw bad();
  }
  if (prop.type === "string" && typeof v !== "string") throw bad();
  return v;
}

class McpError extends Error {
  constructor(readonly code: number, message: string) {
    super(message);
  }
}

async function call(c: Container, msg: Rpc): Promise<unknown> {
  switch (msg.method) {
    case "initialize": {
      const asked = msg.params?.protocolVersion;
      return {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "fuoco", version: VERSION },
        instructions: "Personal finance and movement data. Amounts are in the base currency. Tools marked WRITE change data: "
          + "call them only when the user asks for that change.",
      };
    }
    case "ping":
      return {};
    case "tools/list":
      return { tools: MCP_TOOLS };
    case "tools/call": {
      const name = String(msg.params?.name ?? "");
      const handler = HANDLERS[name];
      if (!handler) throw new McpError(-32602, `Unknown tool: ${name}`);
      const args = argumentsFor(name, (msg.params?.arguments ?? {}) as Record<string, unknown>);
      try {
        return { content: [{ type: "text", text: pyDumps(await handler(c, args)) }], isError: false };
      } catch (err) {
        return { content: [{ type: "text", text: `Error executing tool ${name}: ${(err as Error).message}` }], isError: true };
      }
    }
    default:
      throw new McpError(-32601, `Method not found: ${msg.method}`);
  }
}

/** One JSON-RPC message → its response, or null for a notification. */
export async function handleMcp(c: Container, msg: Rpc): Promise<Record<string, unknown> | null> {
  const isRequest = msg.id !== undefined && msg.id !== null;
  try {
    if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") throw new McpError(-32600, "Invalid Request");
    const result = await call(c, msg);
    return isRequest ? { jsonrpc: "2.0", id: msg.id, result } : null;
  } catch (err) {
    if (!isRequest) return null;
    const e = err instanceof McpError ? err : new McpError(-32603, "Internal error");
    return { jsonrpc: "2.0", id: msg.id, error: { code: e.code, message: e.message } };
  }
}

/** A Streamable HTTP POST body (one message or a batch) → the response body, or null (202). */
export async function handleMcpBody(c: Container, body: unknown): Promise<unknown> {
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((m) => handleMcp(c, m)))).filter(Boolean);
    return out.length ? out : null;
  }
  return handleMcp(c, body as Rpc);
}
