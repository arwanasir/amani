import { Hono } from "hono";
import { z } from "zod";
import { requireUser } from "../auth";
import { askName, nextTurn, openingMessage, startOnboarding } from "../chat";
import { planningTurn } from "../chat-flow";
import { decidePlanRow } from "../plan-decide";
import type { AgentMessage, ChatState, Ctx } from "../chat";
import type { PlanCard } from "../chat-plan";
import type { AppEnv } from "../types";

/** Tests can swap the model call; production never sets this. */
export const testHooks: { call?: import("../intake").ModelCaller } = {};

export const chat = new Hono<AppEnv>();
chat.use(requireUser);

const PAGE = 60;

type Row = {
  id: string;
  role: string;
  text: string;
  chips: string[] | null;
  mood: string | null;
  state: ChatState | null;
  card: unknown;
  created_at: string;
};

const toApi = (r: Row) => ({
  id: r.id,
  role: r.role as "agent" | "user",
  text: r.text,
  chips: r.chips ?? [],
  mood: (r.mood ?? "idle") as "idle" | "happy",
  card: r.card ?? null,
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
    .select("id, role, text, chips, mood, state, card, created_at")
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

  const lastAgent = [...rows].reverse().find((r) => r.role === "agent");
  const lastAny = rows[rows.length - 1];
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
    const { data, error } = await c.get("db").from("messages").insert(row!).select("id, role, text, chips, mood, state, card, created_at").single();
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

  let state: ChatState | null = [...rows].reverse().find((r) => r.role === "agent")?.state ?? null;
  // Keep the conversation consistent with what is really saved.
  if (!info.hasProfile && state?.mode !== "onboarding") state = startOnboarding().state;
  else if (info.hasProfile && !info.hasName && state?.mode !== "ask_name") state = askName().state;
  else if (info.hasProfile && info.hasName && (!state || state.mode === "onboarding" || state.mode === "ask_name"))
    state = { mode: "home", stage: "ask_today" };

  const st = state!;
  const planning = st.mode === "refine" || (st.mode === "home" && st.stage !== "how_are_you");
  const result = planning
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
    .select("id, role, text, chips, mood, state, card, created_at")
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
    .select("id, role, text, chips, mood, state, card, created_at");
  if (insErr || !inserted) return c.json({ error: "db_error" }, 500);
  return c.json({ messages: (inserted as Row[]).map(toApi) });
});
