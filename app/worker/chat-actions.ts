import type { SupabaseClient } from "@supabase/supabase-js";
import { runCheckin } from "./checkin-service";
import type { CheckinInput } from "./checkin-service";
import type { AgentMessage, ChatState } from "./chat";
import { matchTasks } from "./chat-intents";
import type { Intent } from "./chat-intents";
import { logRun, settingsRun } from "./runs";
import type { OpenCard, PlanCard } from "./chat-plan";
import { loadCurrentPlan } from "./current-plan";
import { MAX_FOCUS_MIN, MIN_FOCUS_MIN, startFocusSession } from "./focus-service";
import { runPraiseForUser } from "./praise-service";
import { commitmentInput } from "./schemas";
import { localDay } from "./time";
import type { Bindings } from "./types";

/**
 * What the chat does for the short commands read by chat-intents. Every sentence about a change is
 * built here from the real saved result, so Amani never says something happened that did not.
 */

export type ActionDeps = { env: Bindings; db: SupabaseClient; userId: string; tz: string; now: number };

const MAX_COMMITMENTS = 30;
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const mins = (n: number) => (n >= 60 ? `${Math.floor(n / 60)}h${n % 60 ? ` ${n % 60}m` : ""}` : `${n}m`);

const say = (state: ChatState, text: string, extra: Partial<AgentMessage> = {}): AgentMessage => ({
  text,
  chips: [],
  mood: "idle",
  state,
  ...extra,
});

const TROUBLE = (state: ChatState) => say(state, "I couldn't do that just now, so nothing changed. Please try again in a moment.");

export async function runIntent(d: ActionDeps, intent: Intent, state: ChatState): Promise<AgentMessage[]> {
  switch (intent.kind) {
    case "checkin":
      return checkinTurn(d, state, { status: intent.status, doneTaskIds: [], notStarted: intent.notStarted });
    case "finished":
      return finishedTurn(d, state, intent.what);
    case "start_focus":
      return focusTurn(d, state, intent.minutes, intent.goal);
    case "summary":
      return summaryTurn(d, state);
    case "show_plan":
      return showPlanTurn(d, state);
    case "commitment_unclear":
      return [say(state, "I need the days and the time to add that. For example: add gym every Monday and Wednesday 17:00 to 18:30.")];
    case "commitment":
      return commitmentTurn(d, state, intent);
    default:
      return profileTurn(d, state, intent);
  }
}

// ---------- focus ----------

async function focusTurn(d: ActionDeps, state: ChatState, minutes?: number, goal?: string): Promise<AgentMessage[]> {
  const card: OpenCard = { type: "open", view: "focus" };
  if (minutes === undefined) {
    return [say(state, "Ready when you are. Open the Focus Room and set your goal, or tell me how long, for example: focus for 25 minutes.", { card, mood: "happy" })];
  }
  if (minutes < MIN_FOCUS_MIN || minutes > MAX_FOCUS_MIN) {
    return [say(state, `A focus session can be ${MIN_FOCUS_MIN} to ${MAX_FOCUS_MIN} minutes. Tell me a length in that range.`)];
  }
  const r = await startFocusSession(d.db, d.userId, { plannedMin: minutes, goal: goal?.slice(0, 200) });
  if (!r.ok) {
    if (r.error === "session_active") return [say(state, "A focus session is already running, so I did not start another one.", { card })];
    return [TROUBLE(state)];
  }
  // "auto" makes the app open the Focus Room straight away.
  return [say(state, `Started: ${minutes} minutes of focus${goal ? ` on ${goal}` : ""}. The countdown is in the Focus Room.`, { card: { ...card, auto: true }, mood: "happy" })];
}

// ---------- check-ins ----------

export async function checkinTurn(d: ActionDeps, state: ChatState, input: CheckinInput, finishedTitle?: string): Promise<AgentMessage[]> {
  const r = await runCheckin({ env: d.env, db: d.db, userId: d.userId }, input);
  const err = r.json.error as string | undefined;
  if (r.http !== 200) {
    if (err === "no_approved_plan") return [say(state, "There's no approved plan for today yet, so there is nothing to check in on. Tell me what's on today and I'll plan it.")];
    if (err === "day_over") return [say(state, "Today's working hours are over. Tell me what's on tomorrow and I'll plan it.")];
    if (err === "day_not_started") return [say(state, "Your approved plan is for tomorrow. Check in with me once the day starts.")];
    return [TROUBLE(state)];
  }
  const re = r.json.replan as {
    planId: string; day: string; status: "proposed" | "approved"; autoApplied: boolean; flagged: boolean; explanation: string | null;
    blocks: PlanCard["blocks"]; unscheduled: PlanCard["unscheduled"];
  } | null;
  const lead = finishedTitle ? `Marked "${finishedTitle}" as done. ` : "";
  if (!re) {
    return [say(state, "Good to hear. I'll leave your plan as it is.", { mood: "happy" })];
  }
  const tail = re.autoApplied
    ? "I applied this automatically because everything still fits."
    : "Nothing changes until you approve it.";
  const card: PlanCard = {
    type: "plan",
    kind: "replan",
    messageKind: re.status,
    planId: re.planId,
    day: re.day,
    flagged: re.flagged,
    explanation: re.explanation,
    timezone: d.tz,
    original: "",
    blocks: re.blocks,
    unscheduled: re.unscheduled,
  };
  const body = re.explanation ?? "I re-planned the rest of your day.";
  return [say(state, `${lead}${body} ${tail}`, { card, mood: "idle" })];
}

export async function openTasksToday(d: ActionDeps): Promise<{ id: string; title: string }[]> {
  const day = localDay(d.now, d.tz);
  const { data: di } = await d.db
    .from("day_inputs")
    .select("id")
    .eq("user_id", d.userId)
    .eq("day", day)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!di) return [];
  const { data } = await d.db.from("tasks").select("id, title, status").eq("user_id", d.userId).eq("day_input_id", di.id);
  return (data ?? []).filter((t) => t.status !== "done").map((t) => ({ id: t.id as string, title: t.title as string }));
}

async function finishedTurn(d: ActionDeps, state: ChatState, what: string): Promise<AgentMessage[]> {
  const open = await openTasksToday(d);
  if (open.length === 0) {
    return [say(state, "I don't see any open tasks for today. If you want to plan something, tell me what's on your day.")];
  }
  const hits = matchTasks(open, what);
  if (hits.length === 1) {
    return checkinTurn(d, state, { status: "on_track", doneTaskIds: [hits[0]!.id] }, hits[0]!.title);
  }
  const list = (hits.length > 1 ? hits : open).slice(0, 6);
  return [
    say(
      state,
      hits.length > 1 ? "Which one did you finish? Tap it and I'll mark it done." : `I couldn't match "${what}" to a task. These are still open, tap the one you finished:`,
      { chips: list.map((t) => `I finished ${t.title}`) },
    ),
  ];
}

// ---------- summary and plan ----------

async function summaryTurn(d: ActionDeps, state: ChatState): Promise<AgentMessage[]> {
  const r = await runPraiseForUser({ env: d.env, db: d.db, userId: d.userId });
  if (r.http === 429) return [say(state, String(r.json.message ?? "I can't write another summary right now. Try again later."))];
  if (r.http !== 200) return [TROUBLE(state)];
  const f = r.json.facts as { focusedMin: number; tasksDone: number; tasksTotal: number; goalMin: number; blockedAttempts: number } | undefined;
  const parts: string[] = [];
  if (f) {
    parts.push(`Focus today: ${mins(f.focusedMin)} of your ${mins(f.goalMin)} goal`);
    if (f.tasksTotal > 0) parts.push(`tasks done: ${f.tasksDone} of ${f.tasksTotal}`);
    if (f.blockedAttempts > 0) parts.push(`distractions blocked: ${f.blockedAttempts}`);
  }
  const facts = parts.length > 0 ? `\n\n${parts.join(" · ")}.` : "";
  return [say(state, `${String(r.json.message)}${facts}`, { mood: "happy" })];
}

async function showPlanTurn(d: ActionDeps, state: ChatState): Promise<AgentMessage[]> {
  const r = await loadCurrentPlan(d.db, d.userId);
  if (r.http !== 200) return [TROUBLE(state)];
  const j = r.json as {
    day: string; plan: { id: string; status: "proposed" | "approved"; flagged: boolean; explanation: string | null } | null;
    blocks?: PlanCard["blocks"]; unscheduled?: PlanCard["unscheduled"];
  };
  if (!j.plan) return [say(state, "You don't have a plan yet. Tell me what's on your day and I'll build one.")];
  const card: PlanCard = {
    type: "plan",
    kind: "replan", // no Change button: to change it, say so in the chat
    messageKind: j.plan.status,
    planId: j.plan.id,
    day: j.day,
    flagged: j.plan.flagged,
    explanation: j.plan.explanation,
    timezone: d.tz,
    original: "",
    blocks: j.blocks ?? [],
    unscheduled: j.unscheduled ?? [],
  };
  const text = j.plan.status === "approved" ? "Here's your approved plan." : "Here's your plan. It is still waiting for your approval.";
  return [say(state, text, { card })];
}

// ---------- settings ----------

async function profileTurn(d: ActionDeps, state: ChatState, intent: Exclude<Intent, { kind: "checkin" | "finished" | "start_focus" | "summary" | "show_plan" | "commitment" | "commitment_unclear" }>): Promise<AgentMessage[]> {
  const { data: p, error } = await d.db
    .from("profiles")
    .select("display_name, tone, work_start, work_end, daily_focus_goal_min, max_nudges_per_day, autonomy")
    .eq("user_id", d.userId)
    .maybeSingle();
  if (error || !p) return [TROUBLE(state)];
  const hm = (v: unknown) => String(v).slice(0, 5);

  let patch: Record<string, unknown>;
  let text: string;
  switch (intent.kind) {
    case "set_goal":
      patch = { daily_focus_goal_min: intent.minutes };
      text = `Daily focus goal changed from ${mins(p.daily_focus_goal_min as number)} to ${mins(intent.minutes)}.`;
      break;
    case "set_nudges":
      patch = { max_nudges_per_day: intent.max };
      text = intent.max === 0
        ? `Nudges are off now (was ${p.max_nudges_per_day ?? 4} a day). Reminders you ask for still come through.`
        : `Most nudges per day changed from ${p.max_nudges_per_day ?? 4} to ${intent.max}.`;
      break;
    case "set_tone":
      patch = { tone: intent.tone };
      text = `Tone changed from ${p.tone} to ${intent.tone}.`;
      break;
    case "set_hours":
      patch = { work_start: intent.workStart, work_end: intent.workEnd };
      text = `Working hours changed from ${hm(p.work_start)}-${hm(p.work_end)} to ${intent.workStart}-${intent.workEnd}. This applies to plans I make from now on; your approved plan stays as it is.`;
      break;
    case "set_name":
      patch = { display_name: intent.name };
      text = `Done, I'll call you ${intent.name}${p.display_name ? ` instead of ${p.display_name}` : ""}.`;
      break;
    case "set_autonomy":
      patch = { autonomy: intent.autonomy };
      text = intent.autonomy === "auto"
        ? "Autonomy changed to auto: I'll apply a plan by myself only when everything fits, and I'll still ask when something needs your decision."
        : "Autonomy changed to ask first: I'll never apply a plan without your approval.";
      break;
  }
  const { error: ue } = await d.db.from("profiles").update(patch).eq("user_id", d.userId);
  if (ue) return [TROUBLE(state)];
  await logRun(d.env, settingsRun(d.userId, "profile", patch));
  return [say(state, text, { mood: "happy" })];
}

async function commitmentTurn(
  d: ActionDeps,
  state: ChatState,
  c: Extract<Intent, { kind: "commitment" }>,
): Promise<AgentMessage[]> {
  const parsed = commitmentInput.safeParse({ title: c.title, daysOfWeek: c.daysOfWeek, startTime: c.startTime, endTime: c.endTime });
  if (!parsed.success) return [say(state, "I couldn't add that: check the title (up to 80 characters) and that the end time is after the start time.")];
  const { count, error: ce } = await d.db.from("fixed_commitments").select("id", { count: "exact", head: true }).eq("user_id", d.userId);
  if (ce) return [TROUBLE(state)];
  if ((count ?? 0) >= MAX_COMMITMENTS) return [say(state, `You already have ${MAX_COMMITMENTS} fixed commitments. Remove some in Settings first.`)];
  const p = parsed.data;
  const { error } = await d.db
    .from("fixed_commitments")
    .insert({ user_id: d.userId, title: p.title, days_of_week: p.daysOfWeek, start_time: p.startTime, end_time: p.endTime });
  if (error) return [TROUBLE(state)];
  await logRun(d.env, settingsRun(d.userId, "commitments", { added: p.title, days: p.daysOfWeek, start: p.startTime, end: p.endTime }));
  const days = p.daysOfWeek.length === 7 ? "every day" : p.daysOfWeek.map((n) => DAY_NAMES[n]).join(", ");
  return [
    say(state, `Added: ${p.title}, ${days}, ${p.startTime}-${p.endTime}. I'll plan around it from now on. A plan you already approved is not changed.`, { mood: "happy" }),
  ];
}
