import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { countsAsCheckIn, decideNudge, inWorkingHours, nudgeExtras, startOfLocalDayMs, waterNudge } from "./nudges";
import { logRuns, ruleRun } from "./runs";
import { localDay } from "./time";
import type { Bindings } from "./types";

/**
 * Runs every 5 minutes (Cron Trigger). Uses the server key because no user is signed in.
 * The free Worker allows 50 subrequests per run, so nothing is queried per user: one query per table
 * for everyone (in chunks of ids, paged), the decisions are made in memory, and messages, reminder
 * updates and log rows are each written in one request. About 11 requests for 25 users. No model calls.
 */
const MAX_USERS = 300;
const MAX_REMINDERS = 100;
/** Ids per `in` filter (keeps URLs short) and PostgREST's row cap per request. */
const CHUNK = 100;
const PAGE = 1000;

type Prof = {
  user_id: string;
  timezone: string;
  work_start: string;
  work_end: string;
  daily_focus_goal_min: number;
  max_nudges_per_day: number;
  water_every_min: number;
};

const iso = (ms: number) => new Date(ms).toISOString();
const t5 = (s: string) => String(s).slice(0, 5);

type MessageRow = { user_id: string; role: "agent"; text: string; chips: string[]; mood: "idle"; state: null; card: unknown; nudge_key: string };
const message = (userId: string, key: string, text: string, extras: { chips: string[]; card: unknown } = { chips: [], card: null }): MessageRow =>
  ({ user_id: userId, role: "agent", text, chips: extras.chips, mood: "idle", state: null, card: extras.card, nudge_key: key });

type Page = PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>;

/** All rows matching `ids`, however many, in as few requests as possible. Throws on a failed query. */
async function fetchAll<T>(ids: string[], query: (chunk: string[], from: number, to: number) => Page): Promise<T[]> {
  const rows: T[] = [];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await query(chunk, from, from + PAGE - 1);
      if (error) throw new Error(error.message);
      rows.push(...((data ?? []) as T[]));
      if ((data ?? []).length < PAGE) break;
    }
  }
  return rows;
}

const byUser = <T extends { user_id: string }>(rows: T[]) => {
  const m = new Map<string, T[]>();
  for (const r of rows) m.set(r.user_id, [...(m.get(r.user_id) ?? []), r]);
  return m;
};

/** `userIds` limits a run to those users (tests only; production passes nothing and covers everyone). */
export async function runNudges(
  env: Bindings,
  nowMs = Date.now(),
  userIds?: string[],
): Promise<{ reminders: number; nudges: number }> {
  const db = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const out: MessageRow[] = [];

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
    out.push(message(r.user_id as string, `reminder:${r.id}`, `Reminder: ${r.text}${late ? " (this was due earlier; I could not deliver it on time)" : ""}`));
  }

  // 2. Nudges and water reminders, only for users inside their working hours with either one on.
  let profQ = db
    .from("profiles")
    .select("user_id, timezone, work_start, work_end, daily_focus_goal_min, max_nudges_per_day, water_every_min")
    .or("max_nudges_per_day.gt.0,water_every_min.gt.0")
    .limit(MAX_USERS);
  if (userIds) profQ = profQ.in("user_id", userIds);
  const { data: profs, error: pe } = await profQ;
  if (pe) console.error("profiles_query_failed", pe.message);
  const working = ((profs ?? []) as Prof[]).filter((p) => {
    try {
      return inWorkingHours(nowMs, p.timezone, t5(p.work_start), t5(p.work_end));
    } catch (e) {
      console.error("nudge_user_failed", (e as Error).message); // a bad timezone affects only its owner
      return false;
    }
  });
  try {
    out.push(...(await dueNudges(db, working, nowMs)));
  } catch (e) {
    console.error("nudge_query_failed", (e as Error).message);
  }

  // 3. Save the messages, then mark reminders and write the log. An existing key means "already delivered".
  let delivered: { user_id: string; nudge_key: string }[] = [];
  if (out.length) {
    const { data, error } = await db
      .from("messages")
      .upsert(out, { onConflict: "user_id,nudge_key", ignoreDuplicates: true })
      .select("user_id, nudge_key");
    if (error) {
      console.error("nudge_insert_failed", error.message); // reminders stay pending: the next run retries
      return { reminders: 0, nudges: 0 };
    }
    delivered = data as typeof delivered;
  }
  if (due?.length) {
    const { error } = await db.from("reminders").update({ status: "sent" }).in("id", due.map((r) => r.id as string));
    if (error) console.error("reminder_mark_failed", error.message);
  }

  const sent = new Set(delivered.map((d) => `${d.user_id} ${d.nudge_key}`));
  const isReminder = (m: MessageRow) => m.nudge_key.startsWith("reminder:");
  const saved = out.filter((m) => sent.has(`${m.user_id} ${m.nudge_key}`));
  await logRuns(
    env,
    saved.map((m) => ruleRun(m.user_id, isReminder(m) ? "reminder" : "nudge", { event: "delivered", key: m.nudge_key.split(":")[0] }, { text: m.text })),
  );
  const reminders = saved.filter(isReminder).length;
  const counts = { reminders, nudges: saved.length - reminders };
  console.log("nudge_run_ok", JSON.stringify(counts));
  return counts;
}

type SentRow = { user_id: string; nudge_key: string; created_at: string };
type PlanRow = { user_id: string; id: string; day: string };
type SessionRow = { user_id: string; started_at: string; ended_at: string | null; actual_min: number | null; blocked_attempts: number | null };
type CheckRow = { user_id: string; created_at: string };
type BlockRow = { user_id: string; plan_id: string; id: string; task_id: string | null; title: string | null; starts_at: string; ends_at: string };
type TaskRow = { user_id: string; id: string; status: string };

/** At most one nudge per user (plus a water reminder if due), decided by `decideNudge` from rows fetched for all users at once. */
async function dueNudges(db: SupabaseClient, profs: Prof[], nowMs: number): Promise<MessageRow[]> {
  if (profs.length === 0) return [];
  const ids = profs.map((p) => p.user_id);
  const days = [...new Set(profs.map((p) => localDay(nowMs, p.timezone)))];
  const since = iso(Math.min(...profs.map((p) => startOfLocalDayMs(nowMs, p.timezone))));

  const [sent, plans, sessions, checks] = await Promise.all([
    fetchAll<SentRow>(ids, (c, a, b) => db.from("messages").select("user_id, nudge_key, created_at").in("user_id", c).not("nudge_key", "is", null).gte("created_at", since).order("id").range(a, b)),
    fetchAll<PlanRow>(ids, (c, a, b) => db.from("plans").select("user_id, id, day").in("user_id", c).in("day", days).eq("status", "approved").order("id").range(a, b)),
    fetchAll<SessionRow>(ids, (c, a, b) => db.from("focus_sessions").select("user_id, started_at, ended_at, actual_min, blocked_attempts").in("user_id", c).gte("started_at", since).order("id").range(a, b)),
    fetchAll<CheckRow>(ids, (c, a, b) => db.from("check_ins").select("user_id, created_at").in("user_id", c).gte("created_at", since).order("id").range(a, b)),
  ]);

  // Each user's approved plan for their own local day.
  const dayOf = new Map(profs.map((p) => [p.user_id, localDay(nowMs, p.timezone)]));
  const planOf = new Map(plans.filter((p) => p.day === dayOf.get(p.user_id)).map((p) => [p.user_id, p.id]));
  const blocks = await fetchAll<BlockRow>([...planOf.values()], (c, a, b) =>
    db.from("schedule_blocks").select("user_id, plan_id, id, task_id, title, starts_at, ends_at").in("plan_id", c).eq("kind", "task").order("id").range(a, b));
  const taskIds = [...new Set(blocks.map((x) => x.task_id).filter((x): x is string => Boolean(x)))];
  const tasks = await fetchAll<TaskRow>(taskIds, (c, a, b) => db.from("tasks").select("user_id, id, status").in("id", c).order("id").range(a, b));

  const [sentBy, sessionsBy, checksBy, blocksBy, tasksBy] = [byUser(sent), byUser(sessions), byUser(checks), byUser(blocks), byUser(tasks)];
  const out: MessageRow[] = [];
  for (const p of profs) {
    const dayStart = startOfLocalDayMs(nowMs, p.timezone);
    const today = (s: string) => Date.parse(s) >= dayStart;
    const keys = new Set((sentBy.get(p.user_id) ?? []).filter((r) => today(r.created_at)).map((r) => r.nudge_key));
    const planId = planOf.get(p.user_id);
    const nudge = decideNudge({
      nowMs,
      tz: p.timezone,
      workStart: t5(p.work_start),
      workEnd: t5(p.work_end),
      maxPerDay: p.max_nudges_per_day,
      goalMin: p.daily_focus_goal_min,
      sentToday: [...keys].filter(countsAsCheckIn).length,
      sentKeys: keys,
      hasApprovedPlan: Boolean(planId),
      blocks: (blocksBy.get(p.user_id) ?? [])
        .filter((r) => r.plan_id === planId)
        .map((r) => ({ id: r.id, taskId: r.task_id, title: r.title ?? "Focus block", startsAtMs: Date.parse(r.starts_at), endsAtMs: Date.parse(r.ends_at) })),
      tasks: (tasksBy.get(p.user_id) ?? []).map((t) => ({ id: t.id, status: t.status })),
      sessions: (sessionsBy.get(p.user_id) ?? [])
        .filter((r) => today(r.started_at))
        .map((r) => ({ startedAtMs: Date.parse(r.started_at), endedAtMs: r.ended_at ? Date.parse(r.ended_at) : null, actualMin: r.actual_min, blockedAttempts: r.blocked_attempts ?? 0 })),
      checkInAtMs: (checksBy.get(p.user_id) ?? []).filter((r) => today(r.created_at)).map((r) => Date.parse(r.created_at)),
    });
    if (nudge) out.push(message(p.user_id, nudge.key, nudge.text, nudgeExtras(nudge.kind)));
    const water = waterNudge({ nowMs, tz: p.timezone, workStart: t5(p.work_start), workEnd: t5(p.work_end), everyMin: p.water_every_min, sentKeys: keys });
    if (water) out.push(message(p.user_id, water.key, water.text));
  }
  return out;
}
