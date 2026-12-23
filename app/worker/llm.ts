/**
 * The ONE place the app talks to a language model.
 * Today it speaks the OpenAI-compatible chat API that Groq offers.
 * To change provider, only this file changes.
 */

export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export type ToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string }; // arguments is a JSON string: never trust it
  /** Gemini puts its thought signature here and wants it back with the tool result. */
  extra_content?: unknown;
};

export type ToolSpec = {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
};

export type ModelRequest = {
  model: string;
  messages: ChatMessage[];
  tools?: ToolSpec[];
  toolChoice?: "auto" | "required" | "none";
  temperature?: number;
  maxTokens?: number;
  /** Only sent when set (Gemini's thinking models). */
  reasoningEffort?: "minimal" | "low" | "medium" | "high";
};

export type ModelResponse = {
  text: string | null;
  toolCalls: ToolCall[];
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  /** Rate-limit headers the provider sent back (names and values are not secret). */
  rateLimit: Record<string, string>;
  /** Which model really answered, and which ones failed before it (set by the chain). */
  model?: string;
  failed?: string[];
};

export class ModelError extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null) {
    super(message);
    this.status = status;
  }
}

const GROQ_BASE = "https://api.groq.com/openai/v1";

export async function callModel(
  apiKey: string,
  req: ModelRequest,
  fetchImpl: typeof fetch = fetch,
  baseUrl: string = GROQ_BASE,
): Promise<ModelResponse> {
  const started = Date.now();
  let res: Response;
  try {
    res = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: req.model,
        messages: req.messages,
        tools: req.tools,
        tool_choice: req.tools ? (req.toolChoice ?? "auto") : undefined,
        temperature: req.temperature ?? 0,
        max_tokens: req.maxTokens ?? 1024,
        reasoning_effort: req.reasoningEffort,
      }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new ModelError("network_error", null);
  }

  const rateLimit: Record<string, string> = {};
  res.headers.forEach((value, name) => {
    if (name.startsWith("x-ratelimit") || name === "retry-after") rateLimit[name] = value;
  });

  if (!res.ok) {
    // Never include the request or key in the error: only the status and provider message.
    let detail = "";
    try {
      const body = (await res.json()) as { error?: { message?: string } };
      detail = body.error?.message ?? "";
    } catch {
      /* ignore */
    }
    throw new ModelError(`model_http_${res.status}${detail ? `: ${detail}` : ""}`, res.status);
  }

  const data = (await res.json()) as {
    choices?: { message?: { content?: string | null; tool_calls?: ToolCall[] } }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  };
  const msg = data.choices?.[0]?.message;
  return {
    text: msg?.content ?? null,
    toolCalls: msg?.tool_calls ?? [],
    inputTokens: data.usage?.prompt_tokens ?? 0,
    // Thinking tokens are billed as output but may only show up in the total.
    outputTokens: Math.max(data.usage?.completion_tokens ?? 0, (data.usage?.total_tokens ?? 0) - (data.usage?.prompt_tokens ?? 0)),
    latencyMs: Date.now() - started,
    rateLimit,
  };
}

/** Lists model ids available to this key (used by the spike). */
export async function listModels(apiKey: string): Promise<string[]> {
  const res = await fetch(`${GROQ_BASE}/models`, { headers: { authorization: `Bearer ${apiKey}` } });
  if (!res.ok) throw new ModelError(`model_http_${res.status}`, res.status);
  const data = (await res.json()) as { data?: { id: string }[] };
  return (data.data ?? []).map((m) => m.id).sort();
}
