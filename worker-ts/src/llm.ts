/** OpenAI-style chat completions (port of backend/cloudflare/llm.py): the
 * `llm_model` setting is read the way LiteLLM reads it ("provider/model", or a
 * bare OpenAI/Anthropic name) and sent to that provider's OpenAI-compatible endpoint. */
import { type HttpClient, TransportError } from "./http";

export interface ToolCall {
  id: string;
  type: string;
  function: { name: string; arguments: string };
}

export interface Completion {
  choices: { finish_reason: string | null; message: { content: string | null; tool_calls: ToolCall[] | null } }[];
}

export interface LlmClient {
  /** litellm.completion(**kwargs)-shaped call. */
  complete(kwargs: Record<string, unknown>): Promise<Completion>;
}

export const PROVIDERS: Record<string, string> = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
  mistral: "https://api.mistral.ai/v1",
  groq: "https://api.groq.com/openai/v1",
  deepseek: "https://api.deepseek.com/v1",
  openrouter: "https://openrouter.ai/api/v1",
  xai: "https://api.x.ai/v1",
};
const LITELLM_ONLY = new Set(["api_key", "api_base", "allowed_openai_params", "drop_params", "num_retries"]);

export class LlmError extends Error {}

/** [base_url, model name the provider expects]. */
export function route(model: string): [string, string] {
  const i = model.indexOf("/");
  if (i > 0 && model.slice(0, i) in PROVIDERS && model.slice(i + 1)) return [PROVIDERS[model.slice(0, i)], model.slice(i + 1)];
  if (model.startsWith("claude")) return [PROVIDERS.anthropic, model];
  return [PROVIDERS.openai, model];
}

export class HttpLlmClient implements LlmClient {
  constructor(private readonly http: HttpClient, private readonly timeout = 60) {}

  async complete(kwargs: Record<string, unknown>): Promise<Completion> {
    // No key: fail before sending the finance context anywhere.
    if (!kwargs.api_key) throw new LlmError("Set the LLM API key in Settings first");
    const [base, name] = route(String(kwargs.model));
    const body: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(kwargs)) if (!LITELLM_ONLY.has(k)) body[k] = v;
    body.model = name;
    let r;
    try {
      r = await this.http.post(`${kwargs.api_base || base}/chat/completions`, {
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${kwargs.api_key}` }, json: body, timeout: this.timeout,
      });
    } catch (err) {
      if (err instanceof TransportError) throw new LlmError(`LLM provider unreachable: ${err.message}`);
      throw err;
    }
    if (!r.is_success) {
      let message: string | null = null;
      try {
        const detail = (r.json() as any)?.error ?? {};
        message = typeof detail === "object" ? detail?.message : String(detail);
      } catch {
        message = null;
      }
      throw new LlmError(`LLM provider returned ${r.status_code}: ${message || "error"}`);
    }
    const data = r.json() as any;
    for (const choice of data.choices ?? []) {
      choice.finish_reason ??= null;
      choice.message ??= {};
      choice.message.content ??= null;
      choice.message.tool_calls = choice.message.tool_calls || null;
    }
    return data;
  }
}
