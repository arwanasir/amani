import { Hono } from "hono";
import { z } from "zod";
import { requireUser } from "../auth";
import { CRISIS, askName, nextTurn, openingMessage, startOnboarding } from "../chat";
import { runIntent } from "../chat-actions";
import { companionTurn } from "../companion";
import { planningTurn } from "../chat-flow";
import { parseIntent } from "../chat-intents";
import { decidePlanRow } from "../plan-decide";
import { MAX_REMINDER_CHARS, describeWhen, parseReminder } from "../reminder-parse";
import type { AgentMessage, ChatState, Ctx } from "../chat";
import type { PlanCard } from "../chat-plan";
import type { AppEnv } from "../types";

/** Tests can swap the model call; production never sets this. */
export const testHooks: { call?: import("../intake").ModelCaller; companion?: import("../intake").ModelCaller } = {};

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

  // Proactive nudges carry no conversation state, so they must not count as "the last thing said".
  const talk = rows.filter((r) => r.nudge_key === null);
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
    const [row] = agentRows(userId, [open], Date.now());
    const { data, error } = await c.get("db").from("messages").insert(row!).select(COLS).single();
    if (error || !data) return c.json({ error: "db_error" }, 500);
    rows.push(data as Row);
  }
  return c.json({ messages: rows.map(toApi), needsProfile: !info.hasProfile });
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
  const reminder = planning ? await reminderTurn(db, userId, parsed.data.text, info.ctx.tz, st) : null;
  const intent = planning && !reminder ? parseIntent(parsed.data.text) : null;
  const acted = intent
    ? await runIntent({ env: c.env, db, userId, tz: info.ctx.tz, now: info.ctx.now }, intent, st)
    : null;
  // A friend-like reply from the model. null means: unavailable, over the daily cap, or nothing usable.
  // (Tests that only fake the planning model skip it, so their model-call counts stay exact.)
  const useCompanion = testHooks.call === undefined || testHooks.companion !== undefined;
  const talked =
    !acted && !reminder && st.mode === "home" && useCompanion && !CRISIS.test(parsed.data.text)
      ? await companionTurn(
          { env: c.env, db, userId, tz: info.ctx.tz, now: info.ctx.now, call: testHooks.companion },
          parsed.data.text,
          rows.slice(-12).map((r) => ({ role: r.role as "agent" | "user", text: r.text })),
        )
      : null;
  const result = acted
    ? { replies: acted }
    : talked
    ? { replies: talked }
    : reminder
    ? { replies: [reminder] }
    : planning
    ? { replies: await planningTurn({ env: c.env, db, userId, call: testHooks.call }, st as Extract<ChatState, { mode: "home" | "refine" }>, parsed.data.text) }
    : nextTurn(st, parsed.data.text, info.ctx);
  let replies = result.replies;

  // Save what the turn collected through the normal, validated profile rules.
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
    if (error) replies = [saveFailed(state!)];
  } else if ("saveName" in result && result.saveName) {
    const { error } = await db.from("profiles").update({ display_name: result.saveName }).eq("user_id", userId);
    if (error) replies = [saveFailed(state!)];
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
    profileChanged: "saveProfile" in result && Boolean(result.saveProfile || result.saveName) && replies === result.replies,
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
): Promise<AgentMessage | null> {
  if (CRISIS.test(text)) return null; // the planning turn answers these with the fixed safe reply
  const now = Date.now();
  const r = parseReminder(text, now, tz);
  if (!r) return null;
  const say = (t: string): AgentMessage => ({ text: t, chips: [], mood: "idle", state });
  if (r.kind === "ambiguous") {
    return say(`Do you mean the morning or the evening? Say it with am or pm, for example: remind me to ${r.what} at 5pm.`);
  }
  if (r.kind === "no_time") {
    return say("When should I remind you? For example: remind me to call mom at 5pm, or in 20 minutes.");
  }
  const what = r.what.slice(0, MAX_REMINDER_CHARS);
  const { count, error: ce } = await db
    .from("reminders")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("status", "pending");
  if (ce) return say("I couldn't save that reminder just now, so nothing was set. Please try again.");
  if ((count ?? 0) >= MAX_PENDING_REMINDERS) {
    return say(`You already have ${MAX_PENDING_REMINDERS} reminders waiting, so I did not add this one. Wait for some to go off, then try again.`);
  }
  const { error } = await db.from("reminders").insert({ user_id: userId, text: what, remind_at: new Date(r.remindAtMs).toISOString() });
  if (error) return say("I couldn't save that reminder just now, so nothing was set. Please try again.");
  return {
    text: `Done. I'll remind you at ${describeWhen(r.remindAtMs, now, tz)}: ${what}. It will appear here in the chat within about 5 minutes of that time.`,
    chips: [],
    mood: "happy",
    state,
  };
}
