import { Hono } from "hono";
import { z } from "zod";
import { requireUser } from "../auth";
import { askName, nextTurn, openingMessage, startOnboarding } from "../chat";
import type { AgentMessage, ChatState, Ctx } from "../chat";
import type { AppEnv } from "../types";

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
  created_at: string;
};

const toApi = (r: Row) => ({
  id: r.id,
  role: r.role as "agent" | "user",
  text: r.text,
  chips: r.chips ?? [],
  mood: (r.mood ?? "idle") as "idle" | "happy",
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
    .select("id, role, text, chips, mood, state, created_at")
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
    const { data, error } = await c.get("db").from("messages").insert(row!).select("id, role, text, chips, mood, state, created_at").single();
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

  const result = nextTurn(state!, parsed.data.text, info.ctx);
  let replies = result.replies;

  // Save what the turn collected through the normal, validated profile rules.
  if (result.saveProfile) {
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
  } else if (result.saveName) {
    const { error } = await db.from("profiles").update({ display_name: result.saveName }).eq("user_id", userId);
    if (error) replies = [saveFailed(state!)];
  }

  const t0 = Date.now();
  const userRow = { user_id: userId, role: "user", text: parsed.data.text, created_at: new Date(t0).toISOString() };
  const { data: inserted, error: insErr } = await db
    .from("messages")
    .insert([userRow, ...agentRows(userId, replies, t0 + 1)])
    .select("id, role, text, chips, mood, state, created_at")
    .order("created_at", { ascending: true });
  if (insErr || !inserted) return c.json({ error: "db_error" }, 500);

  return c.json({
    messages: (inserted as Row[]).map(toApi),
    profileChanged: Boolean(result.saveProfile || result.saveName) && replies === result.replies,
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
