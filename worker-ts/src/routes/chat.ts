/** AI chat, stateless: the client sends the full history; the server runs the
 * tool-calling loop and returns the reply and the updated history. */
import { Hono } from "hono";
import { body } from "../body";
import type { AppEnv } from "../context";
import { HttpError } from "../errors";
import { CHAT_TOOLS, runForChat } from "../tools/catalog";

const LUNA = new Set(["gpt-5.6-luna", "gpt-6-luna"]);

export const chatRoutes = new Hono<AppEnv>().post("/", async (ctx) => {
  const c = ctx.var.c;
  const { value } = await body<{ messages: Record<string, unknown>[]; model: string; page_context: string }>(ctx.req.raw, {
    messages: { kind: "list", items: { kind: "any", check: (v: unknown) => v } }, model: { kind: "str" }, page_context: { kind: "str", default: "" },
  });
  const apiKey = await c.settings.get("llm_api_key", "");   // never accepted from the client
  let system = `You are a personal finance assistant. Today is ${c.clock.localNowIso().slice(0, 10)}. `
    + "You have tools to query the user's financial data. Always call a tool to fetch data before answering. "
    + "Prefer the specific tools (net worth, balances, spending, cash flow, transactions, trend) for common "
    + "questions. For anything they don't cover, use run_sql with a read-only SELECT — call get_schema first "
    + "if you're unsure of the exact table or column names. "
    + "Some tools can write data. Never call a WRITE tool unless the user explicitly asks you to make that "
    + "change or has approved a specific proposed change. For bulk recategorization, always preview first. "
    + "Be concise: 1-3 short paragraphs or a bullet list. Use the base currency symbol for amounts.";
  if (value.page_context) system += `\n\nThe user is currently viewing this page data:\n${value.page_context}`;
  const messages: Record<string, unknown>[] = [{ role: "system", content: system }, ...value.messages];
  for (let round = 0; round < 8; round++) {
    const kwargs: Record<string, unknown> = { model: value.model, messages, tools: CHAT_TOOLS, tool_choice: "auto" };
    // Luna models need reasoning off to use function tools on Chat Completions.
    if (LUNA.has(value.model.split("/").at(-1)!)) {
      kwargs.reasoning_effort = "none";
      kwargs.allowed_openai_params = ["reasoning_effort", "tool_choice"];
    }
    if (apiKey) kwargs.api_key = apiKey;
    let response;
    try {
      response = await c.llm.complete(structuredClone(kwargs));
    } catch (err) {
      throw new HttpError(502, err instanceof Error ? err.message : String(err));
    }
    const choice = response.choices[0];
    const msg = choice.message;
    if (choice.finish_reason === "tool_calls" || (msg.tool_calls && msg.tool_calls.length)) {
      const calls = msg.tool_calls ?? [];
      messages.push({ role: "assistant", content: msg.content, tool_calls: calls.map((tc) => ({ id: tc.id, type: "function",
        function: { name: tc.function.name, arguments: tc.function.arguments } })) });
      for (const tc of calls) {
        let args: Record<string, unknown>;
        try {
          args = JSON.parse(tc.function.arguments || "{}");
        } catch (err) {
          throw new HttpError(500, `Invalid tool arguments: ${(err as Error).message}`);
        }
        messages.push({ role: "tool", tool_call_id: tc.id, content: await runForChat(c, tc.function.name, args) });
      }
    } else {
      return ctx.json({ reply: msg.content || "", messages: messages.slice(1) });
    }
  }
  return ctx.json({ reply: "Sorry, I ran out of tool rounds.", messages: value.messages });
});
