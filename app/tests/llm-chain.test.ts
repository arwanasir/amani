import { describe, expect, it } from "vitest";
import { chainCaller, freeGeminiAllowed, geminiSchema, historyFor } from "../worker/llm-chain";
import type { ModelRequest } from "../worker/llm";
import { listCostUsd } from "../worker/pricing";
import type { Bindings } from "../worker/types";

/** Fake providers only: no network, no quota. */
const env: Bindings = {
  SUPABASE_URL: "x",
  SUPABASE_PUBLISHABLE_KEY: "x",
  SUPABASE_SECRET_KEY: "x",
  GROQ_API_KEY: "groq-key",
  GEMINI_API_KEY: "gemini-key",
};
const req: ModelRequest = { model: "chain", messages: [{ role: "user", content: "hi" }] };

const ok = (text: string | null) =>
  new Response(JSON.stringify({ choices: [{ message: { content: text } }], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 20 } }), { status: 200 });
const bad = (status: number) => new Response(JSON.stringify({ error: { message: "nope" } }), { status });

/** Each step answers one request, in order. Records which model and host were asked. */
function fake(...steps: (Response | Error)[]) {
  const seen: { model: string; host: string; key: string }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string) as { model: string };
    seen.push({ model: body.model, host: new URL(url).host, key: (init.headers as Record<string, string>).authorization! });
    const s = steps[seen.length - 1];
    if (!s) throw new Error("called too often");
    if (s instanceof Error) throw s;
    return s;
  }) as unknown as typeof fetch;
  return { seen, fetchImpl };
}

describe("provider chain", () => {
  it("asks Gemini first and reports the real model and all output tokens", async () => {
    const f = fake(ok("hello"));
    const r = await chainCaller(env, { fetchImpl: f.fetchImpl })(req);
    expect(r).toMatchObject({ text: "hello", model: "gemini-3.5-flash-lite", failed: [], outputTokens: 10 });
    expect(f.seen).toEqual([{ model: "gemini-3.5-flash-lite", host: "generativelanguage.googleapis.com", key: "Bearer gemini-key" }]);
  });

  it("moves to Groq qwen, then gpt-oss-20b, on 429, bad request, empty reply or network error", async () => {
    for (const first of [bad(429), bad(400), bad(401), ok(""), new Error("offline")]) {
      const f = fake(first, ok("from qwen"));
      const r = await chainCaller(env, { fetchImpl: f.fetchImpl })(req);
      expect(r.model).toBe("qwen/qwen3.8-27b");
      expect(r.failed).toHaveLength(1);
      expect(f.seen[1]).toMatchObject({ host: "api.groq.com", key: "Bearer groq-key" });
    }
    const f = fake(bad(429), bad(503), ok("last"));
    const r = await chainCaller(env, { fetchImpl: f.fetchImpl })(req);
    expect(r.model).toBe("openai/gpt-oss-20b");
    expect(r.failed).toEqual(["gemini-3.5-flash-lite: http_429", "qwen/qwen3.8-27b: http_503"]);
  });

  it("throws, naming every model, when all fail", async () => {
    const f = fake(bad(429), bad(429), bad(429));
    await expect(chainCaller(env, { fetchImpl: f.fetchImpl })(req)).rejects.toThrow(/all_models_failed.*gemini.*qwen.*gpt-oss/);
  });

  it("starts with Groq without a Gemini key or for European time zones, and honours GEMINI_MODEL", async () => {
    for (const [e, tz] of [[{ ...env, GEMINI_API_KEY: undefined }, "UTC"], [env, "Europe/London"]] as const) {
      const f = fake(ok("x"));
      await chainCaller(e, { timezone: tz, fetchImpl: f.fetchImpl })(req);
      expect(f.seen[0]!.host).toBe("api.groq.com");
    }
    const f = fake(ok("x"));
    await chainCaller({ ...env, GEMINI_MODEL: "gemini-3.6-flash" }, { timezone: "Africa/Addis_Ababa", fetchImpl: f.fetchImpl })(req);
    expect(f.seen[0]!.model).toBe("gemini-3.6-flash");
    expect(freeGeminiAllowed("Asia/Dubai")).toBe(true);
  });

  it("rewrites nullable fields for Gemini", () => {
    expect(
      geminiSchema({ type: "object", properties: { a: { type: ["string", "null"] }, b: { type: "string" } }, required: ["a", "b"] }),
    ).toEqual({ type: "object", properties: { a: { type: "string" }, b: { type: "string" } }, required: ["b"] });
  });

  it("prices by model and date, and invents none", () => {
    expect(listCostUsd("gemini-3.6-flash", 1_000_000, 1_000_000, Date.UTC(2026, 11, 31))).toBeCloseTo(4.5);
    expect(listCostUsd("gemini-3.6-flash", 1_000_000, 1_000_000, Date.UTC(2027, 0, 2))).toBeCloseTo(9);
    expect(listCostUsd("some-other-model", 1, 1)).toBeNull();
  });
});

describe("tool history per provider", () => {
  const call = (id: string, extra?: unknown) => ({ id, type: "function" as const, function: { name: "a", arguments: "{}" }, ...(extra ? { extra_content: extra } : {}) });
  const signature = { google: { thought_signature: "abc" } };
  const toolCallsOf = (m: unknown) => (m as { tool_calls: { extra_content?: unknown }[] }).tool_calls;

  it("keeps Gemini's own signature, adds a placeholder for other models' calls, strips it elsewhere", () => {
    const own = [{ role: "assistant" as const, content: null, tool_calls: [call("1", signature), call("2")] }];
    expect(toolCallsOf(historyFor(own, true)[0]).map((t) => t.extra_content)).toEqual([signature, undefined]);
    const foreign = [{ role: "assistant" as const, content: null, tool_calls: [call("1")] }];
    expect(toolCallsOf(historyFor(foreign, true)[0])[0]!.extra_content).toEqual({ google: { thought_signature: "skip_thought_signature_validator" } });
    expect(JSON.stringify(historyFor(own, false))).not.toContain("thought_signature");
  });
});
