import { FALLBACK_MODEL, PRIMARY_MODEL } from "./intake";
import type { ModelCaller } from "./intake";
import { ModelError, callModel } from "./llm";
import type { ChatMessage, ModelRequest, ModelResponse, ToolSpec } from "./llm";
import type { Bindings } from "./types";

export const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta/openai";
export const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
/** Gemini may spend part of the output budget on thinking, so it gets more room than the Groq models. */
const GEMINI_MAX_TOKENS = 2000;

/** Google's free tier is not offered for users in the EEA, Switzerland or the UK: skip it there. */
export const freeGeminiAllowed = (tz: string) =>
  !tz.startsWith("Europe/") && !["Atlantic/Reykjavik", "Atlantic/Canary", "Atlantic/Madeira", "Atlantic/Azores", "Asia/Nicosia"].includes(tz);

/** Gemini does not take `type: ["string","null"]` or an empty object schema: make optional fields instead. */
export function geminiSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(geminiSchema);
  if (typeof node !== "object" || node === null) return node;
  const o = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) out[k] = geminiSchema(v);
  if (Array.isArray(o.type)) out.type = (o.type as string[]).find((t) => t !== "null");
  if (Array.isArray(o.required) && typeof o.properties === "object" && o.properties !== null) {
    const props = o.properties as Record<string, { type?: unknown }>;
    out.required = (o.required as string[]).filter((name) => !Array.isArray(props[name]?.type));
  }
  return out;
}

const geminiTools = (tools: ToolSpec[] | undefined): ToolSpec[] | undefined =>
  tools?.map((t) => {
    const params = t.function.parameters as { properties?: Record<string, unknown> };
    const empty = Object.keys(params.properties ?? {}).length === 0;
    return {
      type: "function",
      function: {
        name: t.function.name,
        description: t.function.description,
        parameters: (empty ? undefined : geminiSchema(params)) as Record<string, unknown>,
      },
    };
  });

/**
 * Tool history has to suit whoever answers next. Gemini refuses a replayed tool call without its
 * thought signature, so a call made by another model gets Google's "skip the check" placeholder (the
 * first call of each batch only). Other providers get the field removed.
 */
export function historyFor(messages: ChatMessage[], gemini: boolean): ChatMessage[] {
  return messages.map((m) => {
    if (m.role !== "assistant" || !m.tool_calls) return m;
    return {
      ...m,
      tool_calls: m.tool_calls.map((t, i) => {
        const { extra_content, ...plain } = t;
        if (!gemini) return plain;
        if (extra_content || i > 0) return t;
        return { ...plain, extra_content: { google: { thought_signature: "skip_thought_signature_validator" } } };
      }),
    };
  });
}

/** A reply with neither words nor a tool call is useless: treat it as a failure so the next model is tried. */
async function usable(r: Promise<ModelResponse>): Promise<ModelResponse> {
  const res = await r;
  if (!res.text?.trim() && res.toolCalls.length === 0) throw new ModelError("empty_reply", null);
  return res;
}

/**
 * The conversation model with fallbacks, tried in order: Google Gemini (free tier, only if a key is set
 * and the user's region allows it), Groq's main model, Groq's second model, then an optional extra
 * provider. ANY failure (429, error, empty reply) moves on to the next one.
 * The response says which model answered and which ones failed first.
 */
export function chainCaller(env: Bindings, opts: { timezone?: string; fetchImpl?: typeof fetch } = {}): ModelCaller {
  const f = opts.fetchImpl ?? (((input, init) => fetch(input, init)) as typeof fetch);
  return async (req: ModelRequest): Promise<ModelResponse> => {
    const tries: { model: string; run: () => Promise<ModelResponse> }[] = [];
    if (env.GEMINI_API_KEY && freeGeminiAllowed(opts.timezone ?? "UTC")) {
      const model = env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
      const key = env.GEMINI_API_KEY;
      tries.push({
        model,
        run: () =>
          callModel(
            key,
            { ...req, model, messages: historyFor(req.messages, true), tools: geminiTools(req.tools), reasoningEffort: "low", maxTokens: Math.max(req.maxTokens ?? 0, GEMINI_MAX_TOKENS) },
            f,
            GEMINI_BASE,
          ),
      });
    }
    for (const model of [PRIMARY_MODEL, FALLBACK_MODEL]) {
      tries.push({ model, run: () => callModel(env.GROQ_API_KEY, { ...req, model, messages: historyFor(req.messages, false) }, f) });
    }
    if (env.LLM2_BASE_URL && env.LLM2_API_KEY && env.LLM2_MODEL) {
      const { LLM2_BASE_URL: base, LLM2_API_KEY: key, LLM2_MODEL: model } = env;
      tries.push({ model, run: () => callModel(key, { ...req, model, messages: historyFor(req.messages, false) }, f, base.replace(/\/+$/, "")) });
    }

    const failed: string[] = [];
    for (const t of tries) {
      try {
        const res = await usable(t.run());
        return { ...res, model: t.model, failed };
      } catch (e) {
        // Only the status goes in the log: provider messages can be long and are not needed.
        failed.push(`${t.model}: ${e instanceof ModelError ? (e.status === null ? e.message : `http_${e.status}`) : "error"}`);
      }
    }
    throw new ModelError(`all_models_failed (${failed.join("; ")})`, null);
  };
}
