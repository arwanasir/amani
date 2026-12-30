import { Hono } from "hono";
import { z } from "zod";
import { requireUser } from "../auth";
import { CRISIS, askName, dayPart, greeting, nextTurn, openingMessage, startOnboarding } from "../chat";
import { loadCurrentPlan } from "../current-plan";
import { ensureSummaries, openLoopLine, recapLine, recentSummaries } from "../summary";
import { briefing } from "../home";
import type { HomeBlock } from "../home";
import { runIntent } from "../chat-actions";
import { SIMPLE_MODE_LINE, companionTurn, hhmmLocal } from "../companion";
import { planningTurn } from "../chat-flow";
import { parseIntent } from "../chat-intents";
import { decidePlanRow } from "../plan-decide";
import { logRun, ruleRun, settingsRun } from "../runs";
import { MAX_REMINDER_CHARS, describeWhen, parseReminder, parseReminders, resolveMeridiem } from "../reminder-parse";
import { localDay, sentence } from "../time";
import type { AgentMessage, ChatState, Ctx } from "../chat";
import type { PlanCard } from "../chat-plan";
import type { AppEnv } from "../types";

/** Tests can swap the model call; production never sets this. */
export const testHooks: { call?: import("../intake").ModelCaller; companion?: import("../intake").ModelCaller } = {};

/** True when something else is said before "remind me", joined by "and" or punctuation. */
export function saysMoreThanReminder(text: string): boolean {
  const parts = text.split(/\bremind me\b/i);
  if (parts.length < 2) return false;
  const before = parts[0]!;
  return /(\band|[.;!?,])\s*(also\s+|please\s+)?$/i.test(before) && before.replace(/\b(hey|hi|ok|okay|so|and|also|please|amani)\b|[^a-z]/gi, "").length > 8;
}

/** Commands whose own code writes a settings row, so no second "command" row is needed. */
const SELF_LOGGED = new Set(["set_goal", "set_nudges", "set_tone", "set_hours", "set_name", "set_autonomy", "commitment"]);

export const chat = new Hono<AppEnv>();
chat.use(requireUser);

const PAGE = 60;
const COLS = "id, role, text, chips, mood, state, card, nudge_key, created_at";
const MAX_PENDING_REMINDERS = 20;

type Row = {
  id: string;
  role: string;
  text: string;
  chips: string[] | null;
  mood: string | null;
  state: ChatState | null;
  card: unknown;
  nudge_key: string | null;
  created_at: string;
};

const toApi = (r: Row) => ({
  id: r.id,
  role: r.role as "agent" | "user",
  text: r.text,
  chips: r.chips ?? [],
  mood: (r.mood ?? "idle") as "idle" | "happy",
  card: r.card ?? null,
  nudge: r.nudge_key !== null,
  createdAt: r.created_at,
});

const isTimezone = (v: unknown): v is string => {
  if (typeof v !== "string" || v.length > 60) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: v });
    return true;
  } catch {
    return false;
  }
};

async function loadContext(c: { get: (k: "db") => import("@supabase/supabase-js").SupabaseClient; get2?: never }, userId: string, tzHint: unknown) {
  const { data, error } = await c
    .get("db")
    .from("profiles")
    .select("display_name, tone, timezone")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) return null;
  const tz = data?.timezone ?? (isTimezone(tzHint) ? tzHint : "UTC");
  const ctx: Ctx = { tz, tone: data?.tone ?? "friendly", name: data?.display_name ?? null, now: Date.now() };
  return { hasProfile: Boolean(data), hasName: Boolean(data?.display_name), ctx };
}

async function recent(c: { get: (k: "db") => import("@supabase/supabase-js").SupabaseClient }, userId: string) {
  const { data, error } = await c
    .get("db")
    .from("messages")
    .select(COLS)
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(PAGE);
  if (error) return null;
  return (data as Row[]).reverse();
}

/**
 * One conversation per local day: what the screen shows and the model reads. Older messages stay in the
 * database. Setup (no profile or name yet) is never split by day.
 */
export function todaysRows<T extends { created_at: string }>(rows: T[], setUp: boolean, ctx: { tz: string; now: number }): T[] {
  if (!setUp) return rows;
  const today = localDay(ctx.now, ctx.tz);
  return rows.filter((r) => localDay(Date.parse(r.created_at), ctx.tz) === today);
}

/** Inserts messages with strictly increasing timestamps so their order is never ambiguous. */
function agentRows(userId: string, msgs: AgentMessage[], startMs: number) {
  return msgs.map((m, i) => ({
    user_id: userId,
    role: "agent",
    text: m.text,
    chips: m.chips,
    mood: m.mood,
    state: m.state,
    card: m.card ?? null,
    created_at: new Date(startMs + i).toISOString(),
  }));
}

chat.get("/", async (c) => {
  const userId = c.get("userId");
  const info = await loadContext(c, userId, c.req.query("tz"));
  const rows = await recent(c, userId);
  if (!info || !rows) return c.json({ error: "db_error" }, 500);

  const shown = todaysRows(rows, info.hasProfile && info.hasName, info.ctx);
  // Proactive nudges carry no conversation state, so they must not count as "the last thing said".
  const talk = shown.filter((r) => r.nudge_key === null);
  const lastAgent = [...talk].reverse().find((r) => r.role === "agent");
  const lastAny = talk[talk.length - 1];
  const open = openingMessage({
    hasProfile: info.hasProfile,
    hasName: info.hasName,
    last: lastAny
      ? { state: lastAgent?.state ?? null, createdAtMs: Date.parse(lastAny.created_at) }
      : null,
    ctx: info.ctx,
  });

  if (open) {
    // With a plan for today, greet with what is on it rather than asking how you feel.
    if (open.state?.mode === "home" && open.state.stage === "how_are_you") {
      // First open of the day: catch up the summaries, then speak from the last one.
      const db = c.get("db");
      await ensureSummaries({ env: c.env, db, userId, tz: info.ctx.tz, now: info.ctx.now });
      const today = localDay(info.ctx.now, info.ctx.tz);
      const [last] = await recentSummaries(db, userId, today, 1);
      if (last) open.text = greeting(info.ctx, recapLine(last, today)).text;
      const current = await loadCurrentPlan(c.get("db"), userId);
      const { day, plan, blocks } = current.json as { day?: string; plan?: { status: "approved" | "proposed" } | null; blocks?: HomeBlock[] };
      const { tz, name, now } = info.ctx;
      const text = plan && day === localDay(now, tz) ? briefing(blocks ?? [], plan.status, { name, part: dayPart(now, tz) }, now, (ms) => hhmmLocal(ms, tz)) : null;
      const stillOpen = last ? openLoopLine(last, today) : "";
      if (text) Object.assign(open, { text: [text, stillOpen].filter(Boolean).join(" "), chips: [], state: { mode: "home", stage: "idle" } });
    }
    const [row] = agentRows(userId, [open], Date.now());
    const { data, error } = await c.get("db").from("messages").insert(row!).select(COLS).single();
    if (error || !data) return c.json({ error: "db_error" }, 500);
    shown.push(data as Row);
  }
  return c.json({ messages: shown.map(toApi), needsProfile: !info.hasProfile });
});

const turnInput = z.object({
  text: z.string().trim().min(1).max(500),
  tz: z.string().optional(),
});

chat.post("/", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid_json" }, 400);
  }
  const parsed = turnInput.safeParse(body);
  if (!parsed.success) return c.json({ error: "invalid_input" }, 400);

  const userId = c.get("userId");
  const db = c.get("db");
  const info = await loadContext(c, userId, parsed.data.tz);
  const rows = await recent(c, userId);
  if (!info || !rows) return c.json({ error: "db_error" }, 500);

  let state: ChatState | null = [...rows].reverse().find((r) => r.role === "agent" && r.nudge_key === null)?.state ?? null;
  // Keep the conversation consistent with what is really saved.
  if (!info.hasProfile && state?.mode !== "onboarding") state = startOnboarding().state;
  else if (info.hasProfile && !info.hasName && state?.mode !== "ask_name") state = askName().state;
  else if (info.hasProfile && info.hasName && (!state || state.mode === "onboarding" || state.mode === "ask_name"))
    state = { mode: "home", stage: "ask_today" };

  const st = state!;
  const planning = st.mode === "refine" || (st.mode === "home" && st.stage !== "how_are_you");
  // Reminder rules also run right after the greeting.
  const useCompanion = testHooks.call === undefined || testHooks.companion !== undefined;
  // "my exam is on Friday, and remind me to ..." says two things: the model handles both. The reminder
  // rules would act on the second half only, so they run for such a message only if the model cannot.
  const compound = st.mode === "home" && useCompanion && !st.pendingReminder && saysMoreThanReminder(parsed.data.text);
  const checkReminder = () => reminderTurn(db, userId, parsed.data.text, info.ctx.tz, st);
  let remind = !compound && (planning || st.mode === "home") ? await checkReminder() : null;
  let reminder = remind?.reply ?? null;
  // Right after the greeting only a focus request is a command: "I'm fine" there is small talk.
  const command = !reminder && st.mode !== "onboarding" && st.mode !== "ask_name" ? parseIntent(parsed.data.text) : null;
  const intent = planning || command?.kind === "start_focus" ? command : null;
  const acted = intent
    ? await runIntent({ env: c.env, db, userId, tz: info.ctx.tz, now: info.ctx.now }, intent, st)
    : null;
  // A friend-like reply from the model. "simple" means: every model failed, a limit was reached, or
  // nothing usable came back. Then the scripted chat answers and says so.
  // (Tests that only fake the planning model skip it, so their model-call counts stay exact.)
  const talked =
    !acted && !reminder && st.mode === "home" && useCompanion && !CRISIS.test(parsed.data.text)
      ? await companionTurn(
          { env: c.env, db, userId, tz: info.ctx.tz, now: info.ctx.now, call: testHooks.companion, demo: c.get("demo") },
          parsed.data.text,
          todaysRows(rows, true, info.ctx).slice(-12).map((r) => ({ role: r.role as "agent" | "user", text: r.text })),
        )
      : null;
  if (compound && !acted && !(talked && "replies" in talked)) {
    remind = await checkReminder();
    reminder = remind?.reply ?? null;
  }
  const result = acted
    ? { replies: acted }
    : talked && "replies" in talked
    ? { replies: talked.replies }
    : reminder
    ? { replies: [reminder] }
    : planning
    ? { replies: await planningTurn({ env: c.env, db, userId, call: testHooks.call, demo: c.get("demo") }, st as Extract<ChatState, { mode: "home" | "refine" }>, parsed.data.text) }
    : nextTurn(st, parsed.data.text, info.ctx);
  let replies = result.replies;
  if (talked && "simple" in talked && replies.length > 0) {
    const last = replies[replies.length - 1]!;
    replies = [...replies.slice(0, -1), { ...last, text: `${last.text}\n\n${SIMPLE_MODE_LINE}` }];
  }

  // Save what the turn collected through the normal, validated profile rules.
  let saveOk = true;
  if ("saveProfile" in result && result.saveProfile) {
    const { displayName, ...p } = result.saveProfile;
    const { error } = await db.from("profiles").upsert(
      {
        user_id: userId,
        display_name: displayName,
        role_type: p.roleType,
        timezone: p.timezone,
        work_start: p.workStart,
        work_end: p.workEnd,
        peak_focus: p.peakFocus,
        tone: p.tone,
        daily_focus_goal_min: p.dailyFocusGoalMin,
        autonomy: p.autonomy,
        blocked_sites: p.blockedSites,
      },
      { onConflict: "user_id" },
    );
    if (error) [replies, saveOk] = [[saveFailed(state!)], false];
  } else if ("saveName" in result && result.saveName) {
    const { error } = await db.from("profiles").update({ display_name: result.saveName }).eq("user_id", userId);
    if (error) [replies, saveOk] = [[saveFailed(state!)], false];
  }

  // What rules (not the model) did and said in this turn. Settings changes log themselves.
  const onboarding = st.mode === "onboarding" || st.mode === "ask_name";
  const said = replies.map((m) => m.text).join("\n\n").slice(0, 2000);
  if (remind?.set) for (const one of remind.set) await logRun(c.env, ruleRun(userId, "reminder", { event: "set" }, { ...one, reply: said }));
  else if ("saveName" in result && result.saveName && saveOk) await logRun(c.env, settingsRun(userId, "profile", { display_name: result.saveName }));
  else if ("saveProfile" in result && result.saveProfile && saveOk) await logRun(c.env, settingsRun(userId, "profile", { ...result.saveProfile }));
  else if (!onboarding && !(talked && "replies" in talked) && !(intent && SELF_LOGGED.has(intent.kind))) {
    await logRun(c.env, ruleRun(userId, "command", { command: intent?.kind ?? (reminder ? "reminder" : "scripted_reply") }, { reply: said }));
  }

  const t0 = Date.now();
  const userRow = { user_id: userId, role: "user", text: parsed.data.text, created_at: new Date(t0).toISOString() };
  const { data: inserted, error: insErr } = await db
    .from("messages")
    .insert([userRow, ...agentRows(userId, replies, t0 + 1)])
    .select(COLS)
    .order("created_at", { ascending: true });
  if (insErr || !inserted) return c.json({ error: "db_error" }, 500);

  return c.json({
    messages: (inserted as Row[]).map(toApi),
    profileChanged: "saveProfile" in result && Boolean(result.saveProfile || result.saveName) && saveOk,
  });
});

/** Nothing was saved, so we say so and stay on the same question. */
function saveFailed(state: ChatState): AgentMessage {
  return {
    text: "I couldn't save that just now, so nothing changed. Please send your last answer again.",
    chips: [],
    mood: "idle",
    state,
  };
}

const actionInput = z.object({
  messageId: z.uuid(),
  action: z.enum(["approve", "reject", "why", "change"]),
});

/**
 * POST /api/chat/action  { messageId, action }
 * The buttons on a plan card. The card is read from the user's own message (RLS), and approving
 * goes through the same rule as everywhere: only a plan that is still "proposed" can be approved.
 */
chat.post("/action", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid_json" }, 400);
  }
  const parsed = actionInput.safeParse(body);
  if (!parsed.success) return c.json({ error: "invalid_input" }, 400);

  const userId = c.get("userId");
  const db = c.get("db");
  const { data: row, error } = await db
    .from("messages")
    .select("card")
    .eq("id", parsed.data.messageId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) return c.json({ error: "db_error" }, 500);
  const card = row?.card as PlanCard | null | undefined;
  if (!card || card.type !== "plan") return c.json({ error: "not_found" }, 404);

  const idle: ChatState = { mode: "home", stage: "idle" };
  let reply: AgentMessage;
  const { action } = parsed.data;

  if (action === "approve" || action === "reject") {
    const r = await decidePlanRow(db, userId, card.planId, action === "approve" ? "approved" : "rejected");
    if (r === "db_error") return c.json({ error: "db_error" }, 500);
    if (r === "not_found_or_not_proposed") {
      reply = { text: "That plan isn't waiting for a decision any more. It was already decided or replaced.", chips: [], mood: "idle", state: idle };
    } else if (action === "approve") {
      reply = {
        text: "Approved. Your plan is set. I'll keep it as it is unless you tell me you're behind or ask me to change it.",
        chips: [],
        mood: "happy",
        state: idle,
      };
    } else if ((await loadCurrentPlan(db, userId)).json.hasApproved) {
      // Turning down a re-plan leaves the approved plan in force, so say that instead of asking for the day again.
      reply = { text: "Okay, I dropped that change. Your plan stays as it was.", chips: [], mood: "idle", state: idle };
    } else {
      reply = {
        text: "Okay, I dropped that proposal. Nothing is scheduled from it. Tell me your day again, or what to do differently.",
        chips: [],
        mood: "idle",
        state: { mode: "home", stage: "ask_today" },
      };
    }
  } else if (action === "why") {
    const { data: plan } = await db.from("plans").select("explanation").eq("id", card.planId).eq("user_id", userId).maybeSingle();
    reply = {
      text: (plan?.explanation as string | null) || card.explanation || "I put focus work where it fits your hours, kept breaks between blocks, and checked there are no overlaps.",
      chips: [],
      mood: "idle",
      state: idle,
    };
  } else if (card.kind === "replan") {
    reply = {
      text: "To change this plan, tell me what to do differently, for example: move the gym to 5pm. Or tell me your day again and I'll plan it from scratch.",
      chips: [],
      mood: "idle",
      state: idle,
    };
  } else {
    reply = {
      text: "What would you like to change? Tell me in your own words, for example: move the gym to 5pm, or add a call at 2.",
      chips: [],
      mood: "idle",
      state: { mode: "refine", original: card.original, tasks: null },
    };
  }

  await logRun(c.env, ruleRun(userId, "command", { command: `plan_card_${action}` }, { reply: reply.text }));

  const { data: inserted, error: insErr } = await db
    .from("messages")
    .insert(agentRows(userId, [reply], Date.now()))
    .select(COLS);
  if (insErr || !inserted) return c.json({ error: "db_error" }, 500);
  return c.json({ messages: (inserted as Row[]).map(toApi) });
});

/**
 * "remind me to call mom at 5pm": handled with plain rules, no model. Returns a reply, or null when
 * the text is not a reminder request. The conversation state is kept so a plan in progress is not lost.
 */
async function reminderTurn(
  db: import("@supabase/supabase-js").SupabaseClient,
  userId: string,
  text: string,
  tz: string,
  state: ChatState,
): Promise<{ reply: AgentMessage; set?: { text: string; remindAt: string }[] } | null> {
  if (CRISIS.test(text)) return null; // the planning turn answers these with the fixed safe reply
  const now = Date.now();
  const { pendingReminder, ...rest } = state;
  const answered = pendingReminder ? resolveMeridiem(text, pendingReminder, now, tz) : null;
  const several = answered ? null : parseReminders(text, now, tz);
  if (several === "unclear") {
    return { reply: { text: "I couldn't tell which time goes with which, so I set nothing. Send me one reminder per message.", chips: [], mood: "idle", state: rest as ChatState } };
  }
  if (several) return saveReminders(db, userId, several, tz, now, rest as ChatState);
  const r = answered ? ({ kind: "ok", ...answered } as const) : parseReminder(text, now, tz);
  // Right after the greeting, a time the rules cannot read ("in half an hour") is left to the model.
  if (!r || (r.kind === "no_time" && state.mode === "home" && state.stage === "how_are_you")) return null;
  const clean = rest as ChatState;
  const say = (t: string, over: Partial<AgentMessage> = {}) => ({ reply: { text: t, chips: [], mood: "idle", state: clean, ...over } as AgentMessage });
  if (r.kind === "ambiguous") {
    const { hour, minute, day } = r.pending;
    const at = `${hour}${minute ? `:${String(minute).padStart(2, "0")}` : ""}`;
    return say(`Do you mean ${at} in the morning or the evening${day ? " tomorrow" : ""}? Reply am or pm.`, {
      chips: ["am", "pm"],
      state: { ...clean, pendingReminder: r.pending },
    });
  }
  if (r.kind === "no_time") {
    return say("When should I remind you? For example: remind me to call mom at 5pm, or in 20 minutes.");
  }
  return saveReminders(db, userId, [r], tz, now, clean);
}

/** Saves all of them or none, and says each time back. */
async function saveReminders(
  db: import("@supabase/supabase-js").SupabaseClient,
  userId: string,
  list: { what: string; remindAtMs: number }[],
  tz: string,
  now: number,
  state: ChatState,
): Promise<{ reply: AgentMessage; set?: { text: string; remindAt: string }[] }> {
  const say = (t: string, mood: AgentMessage["mood"] = "idle") => ({ reply: { text: t, chips: [], mood, state } as AgentMessage });
  const failed = "I couldn't save that reminder just now, so nothing was set. Please try again.";
  const { count, error: ce } = await db
    .from("reminders")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("status", "pending");
  if (ce) return say(failed);
  if ((count ?? 0) + list.length > MAX_PENDING_REMINDERS) {
    return say(`You can have ${MAX_PENDING_REMINDERS} reminders waiting and already have ${count}, so I did not add ${list.length > 1 ? "these" : "this one"}. Wait for some to go off, then try again.`);
  }
  const rows = list.map((r) => ({ text: r.what.slice(0, MAX_REMINDER_CHARS), at: r.remindAtMs }));
  const { error } = await db
    .from("reminders")
    .insert(rows.map((r) => ({ user_id: userId, text: r.text, remind_at: new Date(r.at).toISOString() })));
  if (error) return say(failed);
  const lines = rows.map((r) => `at ${describeWhen(r.at, now, tz)}: ${sentence(r.text)}`);
  const what = lines.length === 1 ? `I'll remind you ${lines[0]} It` : `I'll remind you:\n${lines.join("\n")}\nEach one`;
  return {
    ...say(`Done. ${what} will appear here in the chat within about 5 minutes of that time.`, "happy"),
    set: rows.map((r) => ({ text: r.text, remindAt: new Date(r.at).toISOString() })),
  };
}
