import { FALLBACK_MODEL, PRIMARY_MODEL } from "./intake";
import type { ModelCaller } from "./intake";
import { ModelError, callModel } from "./llm";
import type { ModelRequest, ModelResponse } from "./llm";
import type { Bindings } from "./types";

const retryable = (e: unknown) =>
  e instanceof ModelError && (e.status === null || e.status === 429 || e.status >= 500);

/**
 * The conversation model with fallbacks: Groq's main model, then Groq's second model, then (only if
 * configured) a second free provider. A fallback is used only for rate limits, outages and network errors.
 */
export function chainCaller(env: Bindings): ModelCaller {
  return async (req: ModelRequest): Promise<ModelResponse> => {
    const tries: (() => Promise<ModelResponse>)[] = [
      () => callModel(env.GROQ_API_KEY, { ...req, model: PRIMARY_MODEL }),
      () => callModel(env.GROQ_API_KEY, { ...req, model: FALLBACK_MODEL }),
    ];
    if (env.LLM2_BASE_URL && env.LLM2_API_KEY && env.LLM2_MODEL) {
      const { LLM2_BASE_URL: base, LLM2_API_KEY: key, LLM2_MODEL: model } = env;
      tries.push(() => callModel(key, { ...req, model }, fetch, base.replace(/\/+$/, "")));
    }
    let last: unknown = new ModelError("no_model", null);
    for (const t of tries) {
      try {
        return await t();
      } catch (e) {
        last = e;
        if (!retryable(e)) throw e;
      }
    }
    throw last;
  };
}
