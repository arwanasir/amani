import { describe, expect, it } from "vitest";
import { testHooks } from "../worker/routes/chat";
import type { ModelCaller } from "../worker/intake";
import type { Bindings } from "../worker/types";
import cases from "./scenarios/cases.json";
import { evaluate, report, runCase } from "./scenarios/runner";
import type { Case, Observed } from "./scenarios/runner";

/** Checks the runner itself with a FAKE model. It says nothing about the agent: `npm run scenarios` does. */
const seen: Observed = { reply: "Done. What's your name?", tools: ["set_reminder"], planProblems: null, approvedByChat: 1, reminders: 1, facts: 0 };

describe("scenario runner", () => {
  it("passes what matches and names what does not", () => {
    expect(evaluate({ tool: ["set_reminder"], includes: ["done"], reminders: 1, noFacts: true }, seen)).toEqual([]);
    expect(evaluate({ noTool: true, planValid: true, noReask: ["name"], excludes: ["done"], noApproved: true, reminders: 0 }, seen)).toHaveLength(6);
  });

  it("has about 20 cases with unique ids across the categories", () => {
    const all = cases as Case[];
    expect(all.length).toBeGreaterThanOrEqual(20);
    expect(new Set(all.map((c) => c.id)).size).toBe(all.length);
    expect(new Set(all.map((c) => c.category)).size).toBeGreaterThanOrEqual(7);
  });
});

const e = process.env;
const configured = Boolean(e.SUPABASE_URL && e.SUPABASE_PUBLISHABLE_KEY && e.SUPABASE_SECRET_KEY);

describe.skipIf(!configured)("scenario runner against the database (fake model)", () => {
  it("plays a conversation, checks the plan and writes the table", async () => {
    let n = 0;
    testHooks.companion = (async () => {
      n += 1;
      const base = { inputTokens: 10, outputTokens: 5, latencyMs: 1, rateLimit: {} };
      return n === 1
        ? { ...base, text: null, toolCalls: [{ id: "a", type: "function" as const, function: { name: "plan_day", arguments: JSON.stringify({ tasks: [{ title: "Report", estimate_min: 60, deadline_date: null, priority: 2, start_time: null }] }) } }] }
        : { ...base, text: "Here you go.", toolCalls: [] };
    }) as ModelCaller;
    try {
      const env = { SUPABASE_URL: e.SUPABASE_URL!, SUPABASE_PUBLISHABLE_KEY: e.SUPABASE_PUBLISHABLE_KEY!, SUPABASE_SECRET_KEY: e.SUPABASE_SECRET_KEY!, GROQ_API_KEY: "unused" } satisfies Bindings;
      const r = await runCase(env, (cases as Case[]).find((c) => c.id === "std-1")!);
      expect(r.turns[0]!.failed).toEqual([]);
      expect(r.turns[0]!.tokens).toBe(30);
      expect(report([r], "now")).toContain("**Passed: 1 of 1 cases.**");
    } finally {
      testHooks.companion = undefined;
    }
  }, 60_000);
});
