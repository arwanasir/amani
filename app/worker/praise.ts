import { FALLBACK_MODEL, PRIMARY_MODEL } from "./intake";
import type { CallLog, ModelCaller } from "./intake";
import { ModelError } from "./llm";
import type { ChatMessage, ModelResponse, ToolSpec } from "./llm";
import { listCostUsd } from "./pricing";

/** Everything the praise may talk about. Computed by code from the database, never by the model. */
export type PraiseFacts = {
  focusedMin: number;
  goalMin: number;
  percentOfGoal: number;
  sessions: number;
  longestSessionMin: number;
  tasksDone: number;
  tasksTotal: number;
  blockedAttempts: number;
};

export type Tone = "friendly" | "direct" | "gentle";

export function computeFacts(input: {
  sessions: { actualMin: number | null; blockedAttempts: number }[];
  goalMin: number;
  tasks: { status: string }[];
}): PraiseFacts {
  const done = input.sessions.filter((s) => s.actualMin !== null);
  const focusedMin = done.reduce((n, s) => n + (s.actualMin ?? 0), 0);
  return {
    focusedMin,
    goalMin: input.goalMin,
    percentOfGoal: Math.round((focusedMin / Math.max(1, input.goalMin)) * 100),
    sessions: done.length,
    longestSessionMin: done.reduce((m, s) => Math.max(m, s.actualMin ?? 0), 0),
    tasksDone: input.tasks.filter((t) => t.status === "done").length,
    tasksTotal: input.tasks.length,
    blockedAttempts: done.reduce((n, s) => n + s.blockedAttempts, 0),
  };
}

/** With nothing to celebrate we say so honestly and do not spend a model call. */
export const hasActivity = (f: PraiseFacts) => f.focusedMin > 0 || f.tasksDone > 0;

export const NO_ACTIVITY_MESSAGE =
  "Nothing is logged yet today. Finish a focus session or tick off a task, and I will have something real to tell you.";

export const MAX_PRAISE_CHARS = 400;

const trim1 = (n: number) => Math.round(n * 10) / 10;

/** Numbers the message may contain: the facts, plus the same minutes written as hours, plus minutes left to the goal. */
export function allowedNumbers(f: PraiseFacts): Set<number> {
  const set = new Set<number>([
    f.focusedMin, f.goalMin, f.percentOfGoal, f.sessions, f.longestSessionMin, f.tasksDone, f.tasksTotal, f.blockedAttempts,
    trim1(f.focusedMin / 60), trim1(f.goalMin / 60), trim1(f.longestSessionMin / 60),
  ]);
  if (f.goalMin > f.focusedMin) {
    set.add(f.goalMin - f.focusedMin);
    set.add(trim1((f.goalMin - f.focusedMin) / 60));
  }
  return set;
}

export const numbersIn = (text: string): number[] =>
  (text.match(/\d+(?:[.,]\d+)?/g) ?? []).map((n) => Number(n.replace(",", ".")));

/** Rejects anything that states a figure we did not give, or that is empty, too long, or contains a link. */
export function checkMessage(message: string, f: PraiseFacts): { ok: true } | { ok: false; reason: string } {
  const m = message.trim();
  if (m.length === 0) return { ok: false, reason: "empty" };
  if (m.length > MAX_PRAISE_CHARS) return { ok: false, reason: "too_long" };
  if (/https?:\/\/|www\./i.test(m) || /[<>]/.test(m)) return { ok: false, reason: "markup_or_link" };
  const allowed = allowedNumbers(f);
  const bad = numbersIn(m).find((n) => !allowed.has(n));
  if (bad !== undefined) return { ok: false, reason: `number_not_in_facts:${bad}` };
  return { ok: true };
}

/** Deterministic praise built only from the facts, in the user's tone. */
export function templatePraise(f: PraiseFacts, tone: Tone): string {
  const parts: string[] = [];
  if (f.focusedMin > 0) {
    parts.push(
      `You focused for ${f.focusedMin} minutes today across ${f.sessions} session${f.sessions === 1 ? "" : "s"}, which is ${f.percentOfGoal}% of your ${f.goalMin}-minute goal.`,
    );
  }
  if (f.tasksDone > 0) parts.push(`You finished ${f.tasksDone} of ${f.tasksTotal} task${f.tasksTotal === 1 ? "" : "s"}.`);
  if (f.blockedAttempts > 0) parts.push(`${f.blockedAttempts} distraction${f.blockedAttempts === 1 ? " was" : "s were"} blocked along the way.`);
  const close = {
    friendly: f.percentOfGoal >= 100 ? "Goal reached. Well done!" : "Nice work, keep it going!",
    direct: f.percentOfGoal >= 100 ? "Goal reached." : "Keep going.",
    gentle: "That is real progress, and every bit counts.",
  }[tone];
  return [...parts, close].join(" ");
}

const TOOL: ToolSpec = {
  type: "function",
  function: {
    name: "write_praise",
    description: "Write the short praise message for the user.",
    parameters: {
      type: "object",
      properties: { message: { type: "string", maxLength: MAX_PRAISE_CHARS } },
      required: ["message"],
    },
  },
};

export function praisePrompt(tone: Tone): string {
  return [
    "You are Amani, a personal focus assistant. Write 2 or 3 short sentences of praise about the user's day.",
    `Tone: ${tone}.`,
    "Use ONLY the facts in the JSON between <facts> tags. Every number you write must appear in the facts (you may state minutes as hours).",
    "Do not mention anything else about the person or their day. Do not give medical, health or mental-health advice.",
    "If the goal was not reached, be encouraging and never guilt-inducing. Plain text only, no links, no lists.",
    "Call write_praise exactly once.",
  ].join("\n");
}

export type PraiseResult = { message: string; source: "model" | "template"; calls: CallLog[] };

const retryable = (e: unknown) =>
  e instanceof ModelError && (e.status === null || e.status === 429 || e.status >= 500);

/**
 * At most 3 model calls. Anything that is not a clean, grounded message ends in the template, so the
 * user always gets an honest answer and a model failure never shows as an error.
 */
export async function runPraise(call: ModelCaller, facts: PraiseFacts, tone: Tone): Promise<PraiseResult> {
  const calls: CallLog[] = [];
  const messages: ChatMessage[] = [
    { role: "system", content: praisePrompt(tone) },
    { role: "user", content: `<facts>${JSON.stringify(facts)}</facts>` },
  ];
  let model = PRIMARY_MODEL;
  let switched = false;

  for (let step = 0; step < 3; step++) {
    let r: ModelResponse;
    try {
      r = await call({ model, messages, tools: [TOOL], toolChoice: "required", temperature: 0.4, maxTokens: 300 });
    } catch (e) {
      const msg = e instanceof ModelError ? e.message : "unknown_error";
      calls.push({ model, tool: null, valid: false, inputTokens: 0, outputTokens: 0, latencyMs: 0, listCostUsd: null, error: msg });
      if (!switched && retryable(e)) {
        switched = true;
        model = FALLBACK_MODEL;
        continue;
      }
      break;
    }

    const tc = r.toolCalls[0];
    let message: string | null = null;
    let problem = "no_tool_call";
    if (tc && tc.function.name === "write_praise") {
      try {
        const args = JSON.parse(tc.function.arguments) as { message?: unknown };
        if (typeof args.message !== "string") problem = "message_missing";
        else {
          const check = checkMessage(args.message, facts);
          if (check.ok) message = args.message.trim();
          else problem = check.reason;
        }
      } catch {
        problem = "arguments_not_json";
      }
    } else if (tc) problem = "unknown_tool";

    calls.push({
      model,
      tool: tc?.function.name ?? null,
      valid: message !== null,
      inputTokens: r.inputTokens,
      outputTokens: r.outputTokens,
      latencyMs: r.latencyMs,
      listCostUsd: listCostUsd(model, r.inputTokens, r.outputTokens),
      error: message ? undefined : problem,
    });
    if (message) return { message, source: "model", calls };

    if (tc) {
      messages.push({ role: "assistant", content: null, tool_calls: [tc] });
      messages.push({
        role: "tool",
        tool_call_id: tc.id,
        content: `Rejected: ${problem}. Write the message again using only numbers from the facts.`,
      });
    } else {
      messages.push({ role: "user", content: "You must call write_praise exactly once." });
    }
  }
  return { message: templatePraise(facts, tone), source: "template", calls };
}
