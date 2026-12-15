import { describe, expect, it } from "vitest";
import { ModelError } from "../worker/llm";
import type { ModelRequest, ModelResponse } from "../worker/llm";
import {
  MAX_PRAISE_CHARS,
  checkMessage,
  computeFacts,
  hasActivity,
  numbersIn,
  runPraise,
  templatePraise,
} from "../worker/praise";
import type { PraiseFacts } from "../worker/praise";

const facts: PraiseFacts = {
  focusedMin: 90,
  goalMin: 120,
  percentOfGoal: 75,
  sessions: 3,
  longestSessionMin: 45,
  tasksDone: 2,
  tasksTotal: 4,
  blockedAttempts: 5,
};

const reply = (message: unknown, raw?: string): ModelResponse => ({
  text: null,
  toolCalls: [{ id: "c1", type: "function", function: { name: "write_praise", arguments: raw ?? JSON.stringify({ message }) } }],
  inputTokens: 100,
  outputTokens: 40,
  latencyMs: 10,
  rateLimit: {},
});

/** A fake model that returns the given replies in order and records what it was asked. */
function fake(steps: (ModelResponse | Error)[]) {
  const requests: ModelRequest[] = [];
  let i = 0;
  const call = async (req: ModelRequest) => {
    requests.push(req);
    const s = steps[Math.min(i++, steps.length - 1)]!;
    if (s instanceof Error) throw s;
    return s;
  };
  return { call, requests };
}

describe("computeFacts", () => {
  it("adds up finished sessions only and counts tasks", () => {
    const f = computeFacts({
      sessions: [
        { actualMin: 30, blockedAttempts: 2 },
        { actualMin: 60, blockedAttempts: 3 },
        { actualMin: null, blockedAttempts: 9 }, // still running: ignored
      ],
      goalMin: 120,
      tasks: [{ status: "done" }, { status: "scheduled" }, { status: "done" }],
    });
    expect(f).toEqual({ focusedMin: 90, goalMin: 120, percentOfGoal: 75, sessions: 2, longestSessionMin: 60, tasksDone: 2, tasksTotal: 3, blockedAttempts: 5 });
  });
  it("handles an empty day", () => {
    const f = computeFacts({ sessions: [], goalMin: 120, tasks: [] });
    expect(f.focusedMin).toBe(0);
    expect(hasActivity(f)).toBe(false);
  });
  it("a finished task alone counts as activity", () => {
    expect(hasActivity(computeFacts({ sessions: [], goalMin: 60, tasks: [{ status: "done" }] }))).toBe(true);
  });
});

describe("checkMessage (the number guard)", () => {
  it("accepts a grounded message, including hours and minutes left", () => {
    expect(checkMessage("You focused 90 minutes, 75% of your goal, over 3 sessions.", facts).ok).toBe(true);
    expect(checkMessage("That is 1.5 hours of focus, 30 minutes from your goal.", facts).ok).toBe(true);
  });
  it("rejects a number that is not in the facts", () => {
    const r = checkMessage("You focused 95 minutes today!", facts);
    expect(r).toEqual({ ok: false, reason: "number_not_in_facts:95" });
  });
  it("rejects empty, too long, and link or markup messages", () => {
    expect(checkMessage("   ", facts).ok).toBe(false);
    expect(checkMessage("a".repeat(MAX_PRAISE_CHARS + 1), facts).ok).toBe(false);
    expect(checkMessage("Great job, see https://example.com", facts).ok).toBe(false);
    expect(checkMessage("Great <b>job</b>", facts).ok).toBe(false);
  });
  it("reads decimals with a comma", () => {
    expect(numbersIn("1,5 hours and 90 minutes")).toEqual([1.5, 90]);
  });
});

describe("templatePraise", () => {
  it("only uses numbers from the facts, for every tone and several days", () => {
    const days: PraiseFacts[] = [
      facts,
      { ...facts, focusedMin: 130, percentOfGoal: 108, tasksDone: 0, blockedAttempts: 0 },
      { ...facts, focusedMin: 0, percentOfGoal: 0, sessions: 0, longestSessionMin: 0, tasksDone: 1, blockedAttempts: 0 },
    ];
    for (const f of days) {
      for (const tone of ["friendly", "direct", "gentle"] as const) {
        const t = templatePraise(f, tone);
        expect(checkMessage(t, f).ok, t).toBe(true);
      }
    }
  });
  it("tones differ", () => {
    const set = new Set((["friendly", "direct", "gentle"] as const).map((t) => templatePraise(facts, t)));
    expect(set.size).toBe(3);
  });
  it("uses singular wording for one session", () => {
    expect(templatePraise({ ...facts, sessions: 1 }, "friendly")).toContain("1 session,");
  });
});

describe("runPraise", () => {
  it("returns a grounded model message and records the call", async () => {
    const m = fake([reply("You put in 90 minutes of focus today, 75% of your goal. Well done!")]);
    const r = await runPraise(m.call, facts, "friendly");
    expect(r.source).toBe("model");
    expect(r.message).toContain("90 minutes");
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]!.valid).toBe(true);
  });

  it("sends only the facts and the tone: no names or ids", async () => {
    const m = fake([reply("Good work: 90 minutes.")]);
    await runPraise(m.call, facts, "gentle");
    const sent = m.requests[0]!.messages.map((x) => String(x.content)).join("\n");
    expect(sent).toContain('"focusedMin":90');
    expect(sent).toContain("Tone: gentle");
    expect(sent).not.toMatch(/@|user_id|userId/);
  });

  it("an invented number is rejected, the model is asked again, and a corrected answer is used", async () => {
    const m = fake([reply("You focused 200 minutes!"), reply("You focused 90 minutes, nice.")]);
    const r = await runPraise(m.call, facts, "friendly");
    expect(r.source).toBe("model");
    expect(r.message).toBe("You focused 90 minutes, nice.");
    expect(r.calls.map((c) => c.valid)).toEqual([false, true]);
    expect(JSON.stringify(m.requests[1]!.messages)).toContain("number_not_in_facts:200");
  });

  it("keeps inventing numbers: falls back to the template after 3 calls", async () => {
    const m = fake([reply("You focused 200 minutes!")]);
    const r = await runPraise(m.call, facts, "direct");
    expect(r.source).toBe("template");
    expect(m.requests).toHaveLength(3);
    expect(checkMessage(r.message, facts).ok).toBe(true);
  });

  it("garbage output (not JSON, wrong tool, no tool) ends in the template", async () => {
    const bad = reply(null, "not json");
    const noTool: ModelResponse = { ...reply(""), toolCalls: [], text: "hello" };
    for (const step of [bad, noTool]) {
      const r = await runPraise(fake([step]).call, facts, "friendly");
      expect(r.source).toBe("template");
    }
  });

  it("a server error switches to the fallback model once; a rate limit then gives the template", async () => {
    const m = fake([new ModelError("rate_limited", 429)]);
    const r = await runPraise(m.call, facts, "friendly");
    expect(r.source).toBe("template");
    expect(m.requests.map((q) => q.model)).toEqual(["qwen/qwen3.8-27b", "openai/gpt-oss-20b"]);
  });

  it("a non-retryable error (bad key) gives the template at once", async () => {
    const m = fake([new ModelError("unauthorized", 401)]);
    const r = await runPraise(m.call, facts, "friendly");
    expect(r.source).toBe("template");
    expect(m.requests).toHaveLength(1);
  });

  it("the fallback model's answer is used when the first model is down", async () => {
    const m = fake([new ModelError("boom", 503), reply("You focused 90 minutes today.")]);
    const r = await runPraise(m.call, facts, "friendly");
    expect(r.source).toBe("model");
    expect(r.calls[1]!.model).toBe("openai/gpt-oss-20b");
  });
});
