/** MCP over stdio for AI clients on this computer (Claude Desktop, …), on the
 * local database: the same tools and handlers as the Worker's /api/mcp.
 *
 *   { "command": "node", "args": ["<repo>/backend/dist/mcp.mjs"], "env": { "DB_PATH": "<repo>/finances.db" } }
 */
import { createInterface } from "node:readline";
import { containerFor, ready } from "../app";
import { handleMcp } from "../mcp";
import { openLocal } from "./runtime";

const local = openLocal();
const c = containerFor(local.env, local.ports());
await ready(c, local.env.DB);
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  let msg: unknown;
  try {
    msg = JSON.parse(line);
  } catch {
    process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })}\n`);
    continue;
  }
  const out = await handleMcp(c, msg as never);
  if (out) process.stdout.write(`${JSON.stringify(out)}\n`);
}
