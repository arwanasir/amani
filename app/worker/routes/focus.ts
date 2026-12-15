import { Hono } from "hono";
import { z } from "zod";
import { requireUser } from "../auth";
import { dayBounds, elapsedMin, sumMinutes } from "../focus-math";
import { localDay } from "../time";
import type { AppEnv } from "../types";

const COLUMNS = "id, task_id, goal, planned_min, started_at, ended_at, actual_min, blocked_attempts";

type Row = {
  id: string;
  task_id: string | null;
  goal: string | null;
  planned_min: number;
  started_at: string;
  ended_at: string | null;
  actual_min: number | null;
  blocked_attempts: number;
};
const toApi = (r: Row) => ({
  id: r.id,
  taskId: r.task_id,
  goal: r.goal,
  plannedMin: r.planned_min,
  startedAt: r.started_at,
  endedAt: r.ended_at,
  actualMin: r.actual_min,
  blockedAttempts: r.blocked_attempts,
});

const startInput = z.object({
  taskId: z.string().uuid().optional(),
  goal: z.string().trim().max(200).optional(),
  plannedMin: z.number().int().min(5).max(240),
});
const endInput = z.object({
  taskDone: z.boolean().optional(),
  /** Reported by the browser extension (a count only). Never lowers the stored value. */
  blockedAttempts: z.number().int().min(0).max(100_000).optional(),
});

async function json(c: { req: { json: () => Promise<unknown> } }): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return undefined;
  }
}

export const focus = new Hono<AppEnv>();
focus.use(requireUser);

focus.post("/start", async (c) => {
  const parsed = startInput.safeParse(await json(c));
  if (!parsed.success) return c.json({ error: "invalid_input" }, 400);
  const { taskId, goal, plannedMin } = parsed.data;
  const db = c.get("db");
  const userId = c.get("userId");

  const active = await db.from("focus_sessions").select("id").eq("user_id", userId).is("ended_at", null).limit(1);
  if (active.error) return c.json({ error: "db_error" }, 500);
  if (active.data.length > 0) {
    return c.json({ error: "session_active", message: "You already have a focus session running. Finish it first." }, 409);
  }

  if (taskId) {
    const t = await db.from("tasks").select("id").eq("id", taskId).eq("user_id", userId).maybeSingle();
    if (t.error) return c.json({ error: "db_error" }, 500);
    if (!t.data) return c.json({ error: "unknown_task" }, 400);
  }

  const { data, error } = await db
    .from("focus_sessions")
    .insert({
      user_id: userId,
      task_id: taskId ?? null,
      goal: goal || null,
      planned_min: plannedMin,
      started_at: new Date().toISOString(), // server time, never the client's
    })
    .select(COLUMNS)
    .single();
  if (error) return c.json({ error: "db_error" }, 500);
  return c.json({ session: toApi(data as Row) });
});

focus.post("/:id/end", async (c) => {
  const parsed = endInput.safeParse((await json(c)) ?? {});
  if (!parsed.success) return c.json({ error: "invalid_input" }, 400);
  const db = c.get("db");
  const userId = c.get("userId");

  const found = await db
    .from("focus_sessions")
    .select(COLUMNS)
    .eq("id", c.req.param("id"))
    .eq("user_id", userId)
    .is("ended_at", null)
    .maybeSingle();
  if (found.error) return c.json({ error: "db_error" }, 500);
  const row = found.data as Row | null;
  if (!row) return c.json({ error: "no_active_session" }, 404);

  const now = Date.now();
  const { data, error } = await db
    .from("focus_sessions")
    .update({
      ended_at: new Date(now).toISOString(),
      actual_min: elapsedMin(Date.parse(row.started_at), now),
      blocked_attempts: Math.max(row.blocked_attempts, parsed.data.blockedAttempts ?? 0),
    })
    .eq("id", row.id)
    .eq("user_id", userId)
    .is("ended_at", null)
    .select(COLUMNS)
    .single();
  if (error) return c.json({ error: "db_error" }, 500);

  // Remember how long this task really took (all its finished sessions), for estimate calibration.
  if (row.task_id) {
    const all = await db
      .from("focus_sessions")
      .select("actual_min")
      .eq("user_id", userId)
      .eq("task_id", row.task_id)
      .not("ended_at", "is", null);
    if (all.error) return c.json({ error: "db_error" }, 500);
    const total = sumMinutes((all.data as { actual_min: number | null }[]).map((r) => ({ actualMin: r.actual_min })));
    const t = await db.from("tasks").update({ actual_min: total }).eq("id", row.task_id).eq("user_id", userId);
    if (t.error) return c.json({ error: "db_error" }, 500);
  }

  if (parsed.data.taskDone && row.task_id) {
    const t = await db.from("tasks").update({ status: "done" }).eq("id", row.task_id).eq("user_id", userId);
    if (t.error) return c.json({ error: "db_error" }, 500);
  }
  return c.json({ session: toApi(data as Row) });
});

focus.get("/today", async (c) => {
  const db = c.get("db");
  const userId = c.get("userId");

  const prof = await db
    .from("profiles")
    .select("timezone, daily_focus_goal_min")
    .eq("user_id", userId)
    .maybeSingle();
  if (prof.error) return c.json({ error: "db_error" }, 500);
  if (!prof.data) return c.json({ error: "profile_required" }, 400);
  const tz = prof.data.timezone as string;

  const day = localDay(Date.now(), tz);
  const { start, end } = dayBounds(day, tz);
  const [todays, active] = await Promise.all([
    db
      .from("focus_sessions")
      .select(COLUMNS)
      .eq("user_id", userId)
      .gte("started_at", new Date(start).toISOString())
      .lt("started_at", new Date(end).toISOString())
      .order("started_at", { ascending: false }),
    db.from("focus_sessions").select(COLUMNS).eq("user_id", userId).is("ended_at", null).limit(1),
  ]);
  if (todays.error || active.error) return c.json({ error: "db_error" }, 500);

  const sessions = (todays.data as Row[]).map(toApi);
  return c.json({
    day,
    now: Date.now(), // lets the browser correct for a wrong local clock
    goalMin: prof.data.daily_focus_goal_min as number,
    focusedMin: sumMinutes(sessions),
    active: active.data.length ? toApi(active.data[0] as Row) : null,
    sessions: sessions.filter((s) => s.endedAt !== null),
  });
});
