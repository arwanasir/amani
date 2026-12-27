import { Hono } from "hono";
import { requireUser } from "../auth";
import { loadBlocks, loadCurrentPlan } from "../current-plan";
import { dayBounds, sumMinutes } from "../focus-math";
import { actionLabel, nextWatch, planChanges } from "../home";
import type { ActionRow, HomeBlock } from "../home";
import { countsAsCheckIn } from "../nudges";
import type { AppEnv } from "../types";
import { localDay } from "../time";

export const home = new Hono<AppEnv>();
home.use(requireUser);

const MAX_ACTIONS = 8;
/** Rows that can have changed or delivered something (chat rows only repeat what these record). */
const ACTION_KINDS = ["schedule", "intake", "replan", "reminder", "nudge", "settings", "command"];

type CurrentPlanJson = {
  day: string;
  plan: { id: string; status: "proposed" | "approved"; flagged: boolean; explanation: string | null } | null;
  hasApproved: boolean;
  blocks?: HomeBlock[];
  unscheduled?: { taskId: string; title: string; remainingMin: number }[];
};

const t5 = (s: unknown) => String(s).slice(0, 5);

/**
 * GET /api/home: everything the Today screen shows, in one request. Read only.
 * The plan in force, a waiting proposal with what it would change, focus minutes,
 * what Amani will do next on its own, and what it did today.
 */
home.get("/", async (c) => {
  const db = c.get("db");
  const userId = c.get("userId");
  const fail = () => c.json({ error: "db_error" }, 500);

  const prof = await db
    .from("profiles")
    .select("display_name, timezone, work_start, work_end, daily_focus_goal_min, max_nudges_per_day")
    .eq("user_id", userId)
    .maybeSingle();
  if (prof.error) return fail();
  if (!prof.data) return c.json({ error: "profile_required" }, 400);
  const p = prof.data;
  const tz = p.timezone as string;

  const current = await loadCurrentPlan(db, userId);
  if (current.http !== 200) return fail();
  const cur = current.json as CurrentPlanJson;

  const now = Date.now();
  const today = localDay(now, tz);
  const { start, end } = dayBounds(today, tz);
  const since = new Date(start).toISOString();

  // A proposal on top of an approved plan is a re-plan: the approved one stays in force until you decide.
  let inForce = cur.blocks ?? [];
  let approved: HomeBlock[] | null = cur.plan?.status === "approved" ? inForce : null;
  if (cur.plan?.status === "proposed" && cur.hasApproved) {
    const row = await db
      .from("plans")
      .select("id")
      .eq("user_id", userId)
      .eq("day", cur.day)
      .eq("status", "approved")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (row.error || !row.data) return fail();
    const blocks = await loadBlocks(db, userId, row.data.id as string);
    if (!blocks) return fail();
    approved = blocks;
    inForce = blocks;
  }

  const taskIds = [...new Set([...inForce, ...(cur.blocks ?? [])].map((b) => b.taskId).filter((x): x is string => Boolean(x)))];
  const [tasks, sessions, active, reminder, sent, checks, runs] = await Promise.all([
    taskIds.length ? db.from("tasks").select("id, status").eq("user_id", userId).in("id", taskIds) : Promise.resolve({ data: [], error: null }),
    db.from("focus_sessions").select("started_at, ended_at, actual_min, blocked_attempts").eq("user_id", userId).gte("started_at", since).lt("started_at", new Date(end).toISOString()),
    db.from("focus_sessions").select("id, task_id, goal, planned_min, started_at").eq("user_id", userId).is("ended_at", null).limit(1),
    db.from("reminders").select("text, remind_at").eq("user_id", userId).eq("status", "pending").order("remind_at").limit(1),
    db.from("messages").select("nudge_key").eq("user_id", userId).not("nudge_key", "is", null).gte("created_at", since),
    db.from("check_ins").select("created_at").eq("user_id", userId).gte("created_at", since),
    db.from("agent_runs").select("kind, status, input, output, created_at").eq("user_id", userId).in("kind", ACTION_KINDS).gte("created_at", since).order("created_at", { ascending: false }).limit(40),
  ]);
  if (tasks.error || sessions.error || active.error || reminder.error || sent.error || checks.error || runs.error) return fail();

  const statuses = (tasks.data ?? []) as { id: string; status: string }[];
  const done = new Set(statuses.filter((t) => t.status === "done").map((t) => t.id));
  const keys = new Set((sent.data ?? []).map((m) => m.nudge_key as string));
  const spans = (sessions.data ?? []).map((s) => ({
    startedAtMs: Date.parse(s.started_at as string),
    endedAtMs: s.ended_at ? Date.parse(s.ended_at as string) : null,
    actualMin: s.actual_min as number | null,
    blockedAttempts: (s.blocked_attempts as number | null) ?? 0,
  }));

  // Nudges follow the approved plan of today only, exactly like the cron job.
  const todays = cur.day === today ? approved : null;
  const pending = reminder.data?.[0];
  const watching = nextWatch(
    {
      nowMs: now,
      tz,
      workStart: t5(p.work_start),
      workEnd: t5(p.work_end),
      maxPerDay: p.max_nudges_per_day as number,
      goalMin: p.daily_focus_goal_min as number,
      sentToday: [...keys].filter(countsAsCheckIn).length,
      sentKeys: keys,
      hasApprovedPlan: Boolean(todays),
      blocks: (todays ?? [])
        .filter((b) => b.kind === "task")
        // Real block ids, so a nudge the cron job already sent is not announced again.
        .map((b) => ({ id: b.id!, taskId: b.taskId, title: b.title, startsAtMs: Date.parse(b.startsAt), endsAtMs: Date.parse(b.endsAt) })),
      tasks: statuses,
      sessions: spans,
      checkInAtMs: (checks.data ?? []).map((r) => Date.parse(r.created_at as string)),
    },
    pending ? { text: pending.text as string, remindAtMs: Date.parse(pending.remind_at as string) } : null,
  );

  const actions = (runs.data ?? [])
    .flatMap((r) => {
      const label = actionLabel(r as ActionRow);
      return label ? [{ at: r.created_at as string, label }] : [];
    })
    .slice(0, MAX_ACTIONS);

  const running = active.data?.[0];
  const proposal =
    cur.plan?.status === "proposed"
      ? {
          planId: cur.plan.id,
          flagged: cur.plan.flagged,
          explanation: cur.plan.explanation,
          isReplan: cur.hasApproved,
          changes: cur.hasApproved ? planChanges(approved ?? [], cur.blocks ?? [], done, now) : [],
        }
      : null;

  return c.json({
    now,
    today,
    day: cur.day,
    timezone: tz,
    name: (p.display_name as string | null) ?? null,
    /** "approved" blocks are in force; "proposed" ones are only waiting for your OK. */
    status: !cur.plan ? null : approved ? "approved" : "proposed",
    blocks: inForce.map((b) => ({ ...b, done: b.taskId ? done.has(b.taskId) : false })),
    unscheduled: cur.unscheduled ?? [],
    proposal,
    focus: {
      goalMin: p.daily_focus_goal_min as number,
      focusedMin: sumMinutes(spans),
      active: running
        ? { taskId: running.task_id as string | null, goal: running.goal as string | null, plannedMin: running.planned_min as number, startedAt: running.started_at as string }
        : null,
    },
    watching,
    actions,
  });
});
