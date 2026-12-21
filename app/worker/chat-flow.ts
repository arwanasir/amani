import { CRISIS } from "./chat";
import type { AgentMessage, ChatState } from "./chat";
import { followUpQuestions, isSkip, makeCard, mergeText, planSummary, questionsText, SKIP_CHIP } from "./chat-plan";
import { extractDay, handleNonTasks, logExtractOnly, prepareDay, savePlan } from "./day-service";
import type { Deps, Extracted } from "./day-service";
import type { ParsedTask } from "./intake";
import { OUT_OF_SCOPE_MESSAGES } from "./safety";

/**
 * One planning turn of the chat: the model reads the text (language only), code builds
 * the plan, and the reply is built from what was really saved.
 * Whatever goes wrong, the user's current plan is left exactly as it was, and we say so.
 */

const idle: ChatState = { mode: "home", stage: "idle" };
const msg = (text: string, state: ChatState, over: Partial<AgentMessage> = {}): AgentMessage => ({
  text,
  chips: [],
  mood: "idle",
  state,
  ...over,
});

export async function planningTurn(
  d: Deps,
  state: Extract<ChatState, { mode: "home" | "refine" }>,
  userText: string,
): Promise<AgentMessage[]> {
  const retryState: ChatState = state.mode === "refine" ? state : { mode: "home", stage: "ask_today" };

  if (CRISIS.test(userText)) return [msg(OUT_OF_SCOPE_MESSAGES.mental_health_crisis, retryState)];

  // What are we planning from, and may we still ask a follow-up?
  let rawText = userText;
  let known: ParsedTask[] | null = null;
  let allowFollowUp = true;
  if (state.mode === "refine") {
    allowFollowUp = false;
    if (state.tasks === null) {
      if (isSkip(userText)) return [msg("Okay, I'll leave the plan as it is.", idle)];
      rawText = mergeText(state.original, userText, true);
    } else if (isSkip(userText)) {
      known = state.tasks;
      rawText = state.original;
    } else {
      rawText = mergeText(state.original, userText, false);
    }
  }

  const p = await prepareDay(d);
  if ("fail" in p) {
    const m = typeof p.fail.body.message === "string" ? p.fail.body.message : null;
    const text =
      p.fail.status === 409
        ? "You already approved a plan for this day, so I won't replace it from here. Tell me if things changed, for example \"I'm behind\", and I'll re-plan."
        : (m ?? "I couldn't do that right now. Nothing was changed. Please try again in a moment.");
    return [msg(text, p.fail.status === 409 ? idle : retryState)];
  }

  let ex: Extracted;
  let tasks: ParsedTask[];
  if (known) {
    // The follow-up was skipped: no new model call. Logged as a schedule run, not an intake run.
    tasks = known;
    ex = {
      outcome: { kind: "tasks", tasks },
      started: Date.now(),
      logBase: { userId: d.userId, kind: "schedule", input: { fromFollowUp: "skipped" }, toolCalls: [], model: null, inputTokens: 0, outputTokens: 0, listCostUsd: 0 },
    };
  } else {
    ex = await extractDay(d, p.prep, rawText);
    const non = await handleNonTasks(d, ex);
    if (non) {
      if (non.kind === "failed") {
        return [msg(`${String(non.fail.body.message)} Your current plan is unchanged.`, retryState)];
      }
      if (non.kind === "out_of_scope") return [msg(non.body.outOfScope.message, idle)];
      return [msg(non.body.message, { mode: "home", stage: "ask_today" })];
    }
    if (ex.outcome.kind !== "tasks") return [msg("Something went wrong. Nothing was changed.", retryState)];
    tasks = ex.outcome.tasks;
  }

  if (allowFollowUp) {
    const qs = followUpQuestions(tasks);
    if (qs.length > 0) {
      await logExtractOnly(d, ex, tasks.length);
      return [msg(questionsText(qs), { mode: "refine", original: rawText, tasks }, { chips: [SKIP_CHIP] })];
    }
  }

  const saved = await savePlan(d, p.prep, ex, rawText, tasks);
  if ("fail" in saved) {
    return [msg("I couldn't save the plan, so nothing was changed. Please try again.", retryState)];
  }
  return [
    msg(planSummary(saved.body, p.prep.autonomy), idle, {
      mood: saved.body.autoApplied ? "happy" : "idle",
      card: makeCard(saved.body, p.prep.profile.timezone, rawText),
    }),
  ];
}
