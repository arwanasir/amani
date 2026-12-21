import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { decideNudge, inWorkingHours, nudgeExtras, startOfLocalDayMs } from "./nudges";
import { localDay } from "./time";
import type { Bindings } from "./types";

/**
 * Runs every 5 minutes (Cron Trigger). Uses the server key because no user is signed in.
 * Cost per run: 1 query for due reminders, 1 for profiles, and a handful of small queries only
 * for users who are inside their working hours and have nudges switched on. No model calls.
 */
const MAX_USERS = 300;
const MAX_REMINDERS = 100;

type Prof = {
  user_id: string;
  timezone: string;
  work_start: string;
  work_end: string;
  daily_focus_goal_min: number;
  max_nudges_per_day: number;
};

const iso = (ms: number) => new Date(ms).toISOString();
const t5 = (s: string) => String(s).slice(0, 5);

async function deliver(
  db: SupabaseClient,
  userId: string,
  key: string,
  text: string,
  extras: { chips: string[]; card: unknown } = { chips: [], card: null },
): Promise<boolean> {
  const { data, error } = await db
    .from("messages")
    .upsert(
      { user_id: userId, role: "agent", text, chips: extras.chips, mood: "idle", state: null, card: extras.card, nudge_key: key },
      { onConflict: "user_id,nudge_key", ignoreDuplicates: true },
    )
    .select("id");
  if (error) {
    console.error("nudge_insert_failed", error.message);
    return false;
  }
  return (data ?? []).length > 0;
}

/** `userIds` limits a run to those users (tests only; production passes nothing and covers everyone). */
export async function runNudges(
  env: Bindings,
  nowMs = Date.now(),
  userIds?: string[],
): Promise<{ reminders: number; nudges: number }> {
  const db = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  let reminders = 0;
  let nudges = 0;

  // 1. Reminders the user asked for: delivered when due, whatever the hour, not counted in the daily maximum.
  let dueQ = db
    .from("reminders")
    .select("id, user_id, text, remind_at")
    .eq("status", "pending")
    .lte("remind_at", iso(nowMs))
    .order("remind_at")
    .limit(MAX_REMINDERS);
  if (userIds) dueQ = dueQ.in("user_id", userIds);
  const { data: due, error: de } = await dueQ;
  if (de) console.error("reminders_query_failed", de.message);
  for (const r of due ?? []) {
    const late = nowMs - Date.parse(r.remind_at as string) > 30 * 60_000;
    const text = `Reminder: ${r.text}${late ? " (this was due earlier; I could not deliver it on time)" : ""}`;
    const ok = await deliver(db, r.user_id as string, `reminder:${r.id}`, text);
    // Mark sent either way: an existing row for this key means it was already delivered.
    const { error } = await db.from("reminders").update({ status: "sent" }).eq("id", r.id as string);
    if (error) console.error("reminder_mark_failed", error.message);
    if (ok) reminders += 1;
  }

  // 2. Nudges, only for users inside their working hours with nudges on.
  let profQ = db
    .from("profiles")
    .select("user_id, timezone, work_start, work_end, daily_focus_goal_min, max_nudges_per_day")
    .gt("max_nudges_per_day", 0)
    .limit(MAX_USERS);
  if (userIds) profQ = profQ.in("user_id", userIds);
  const { data: profs, error: pe } = await profQ;
  if (pe) {
    console.error("profiles_query_failed", pe.message);
    return { reminders, nudges };
  }
  for (const p of (profs ?? []) as Prof[]) {
    try {
      if (!inWorkingHours(nowMs, p.timezone, t5(p.work_start), t5(p.work_end))) continue;
      if (await nudgeUser(db, p, nowMs)) nudges += 1;
    } catch (e) {
      console.error("nudge_user_failed", (e as Error).message);
    }
  }
  console.log("nudge_run_ok", JSON.stringify({ reminders, nudges }));
  return { reminders, nudges };
}

async function nudgeUser(db: SupabaseClient, p: Prof, nowMs: number): Promise<boolean> {
  const day = localDay(nowMs, p.timezone);
  const dayStart = iso(startOfLocalDayMs(nowMs, p.timezone));

  const [sent, plan, sessions, checks] = await Promise.all([
    db.from("messages").select("nudge_key").eq("user_id", p.user_id).not("nudge_key", "is", null).gte("created_at", dayStart),
    db.from("plans").select("id").eq("user_id", p.user_id).eq("day", day).eq("status", "approved").limit(1),
    db.from("focus_sessions").select("started_at, ended_at, actual_min, blocked_attempts").eq("user_id", p.user_id).gte("started_at", dayStart),
    db.from("check_ins").select("created_at").eq("user_id", p.user_id).gte("created_at", dayStart),
  ]);
  if (sent.error || plan.error || sessions.error || checks.error) return false;

  const keys = new Set((sent.data ?? []).map((r) => r.nudge_key as string));
  const sentToday = [...keys].filter((k) => !k.startsWith("reminder:")).length;
  const planId = (plan.data ?? [])[0]?.id as string | undefined;

  let blocks: { id: string; taskId: string | null; title: string; startsAtMs: number; endsAtMs: number }[] = [];
  let tasks: { id: string; status: string }[] = [];
  if (planId) {
    const b = await db
      .from("schedule_blocks")
      .select("id, task_id, title, starts_at, ends_at")
      .eq("user_id", p.user_id)
      .eq("plan_id", planId)
      .eq("kind", "task");
    if (b.error) return false;
    blocks = (b.data ?? []).map((r) => ({
      id: r.id as string,
      taskId: (r.task_id as string | null) ?? null,
      title: (r.title as string | null) ?? "Focus block",
      startsAtMs: Date.parse(r.starts_at as string),
      endsAtMs: Date.parse(r.ends_at as string),
    }));
    const ids = [...new Set(blocks.map((x) => x.taskId).filter((x): x is string => Boolean(x)))];
    if (ids.length) {
      const t = await db.from("tasks").select("id, status").eq("user_id", p.user_id).in("id", ids);
      if (t.error) return false;
      tasks = (t.data ?? []) as { id: string; status: string }[];
    }
  }

  const nudge = decideNudge({
    nowMs,
    tz: p.timezone,
    workStart: t5(p.work_start),
    workEnd: t5(p.work_end),
    maxPerDay: p.max_nudges_per_day,
    goalMin: p.daily_focus_goal_min,
    sentToday,
    sentKeys: keys,
    hasApprovedPlan: Boolean(planId),
    blocks,
    tasks,
    sessions: (sessions.data ?? []).map((s) => ({
      startedAtMs: Date.parse(s.started_at as string),
      endedAtMs: s.ended_at ? Date.parse(s.ended_at as string) : null,
      actualMin: (s.actual_min as number | null) ?? null,
      blockedAttempts: (s.blocked_attempts as number) ?? 0,
    })),
    checkInAtMs: (checks.data ?? []).map((c) => Date.parse(c.created_at as string)),
  });
  if (!nudge) return false;
  return deliver(db, p.user_id, nudge.key, nudge.text, nudgeExtras(nudge.kind));
}
