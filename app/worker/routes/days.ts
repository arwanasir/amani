import { Hono } from "hono";
import { z } from "zod";
import { requireUser } from "../auth";
import { loadBlocks } from "../current-plan";
import { dayBounds, sumMinutes } from "../focus-math";
import { logRun, settingsRun } from "../runs";
import { ensureSummaries } from "../summary";
import { localDay } from "../time";
import type { AppEnv } from "../types";

export const days = new Hono<AppEnv>();
days.use(requireUser);

const MAX_DAYS = 30;
const dayParam = z.iso.date();

/** The time zone, and the first day Amani may remember ("" = all of them). */
async function profileOf(c: import("hono").Context<AppEnv>): Promise<{ tz: string; memoryFrom: string } | null | undefined> {
  const { data, error } = await c.get("db").from("profiles").select("timezone, memory_from").eq("user_id", c.get("userId")).maybeSingle();
  if (error) return undefined;
  return data ? { tz: data.timezone as string, memoryFrom: (data.memory_from as string | null) ?? "" } : null;
}

/** GET /api/days: the journal. Past days with an approved plan, a focus session or a summary, newest first. */
days.get("/", async (c) => {
  const prof = await profileOf(c);
  if (prof === undefined) return c.json({ error: "db_error" }, 500);
  if (prof === null) return c.json({ error: "profile_required" }, 400);
  const { tz, memoryFrom } = prof;
  const db = c.get("db");
  const userId = c.get("userId");
  const today = localDay(Date.now(), tz);
  await ensureSummaries({ env: c.env, db, userId, tz, now: Date.now() });

  const [plans, sessions, summaries] = await Promise.all([
    db.from("plans").select("day").eq("user_id", userId).eq("status", "approved").lt("day", today).order("day", { ascending: false }).limit(200),
    db.from("focus_sessions").select("started_at, actual_min").eq("user_id", userId).order("started_at", { ascending: false }).limit(500),
    db.from("daily_summaries").select("day, summary, hidden").eq("user_id", userId).lt("day", today).order("day", { ascending: false }).limit(200),
  ]);
  if (plans.error || sessions.error || summaries.error) return c.json({ error: "db_error" }, 500);

  const focused = new Map<string, number>();
  for (const s of sessions.data) {
    const day = localDay(Date.parse(s.started_at as string), tz);
    focused.set(day, (focused.get(day) ?? 0) + ((s.actual_min as number | null) ?? 0));
  }
  const hidden = new Set(summaries.data.filter((s) => s.hidden).map((s) => s.day as string));
  const text = new Map(summaries.data.filter((s) => !s.hidden).map((s) => [s.day as string, s.summary as string]));
  const all = new Set([...plans.data.map((p) => p.day as string), ...[...focused.keys()].filter((d) => d < today), ...text.keys()]);
  return c.json({
    days: [...all]
      .filter((day) => day >= memoryFrom && !hidden.has(day))
      .sort()
      .reverse()
      .slice(0, MAX_DAYS)
      .map((day) => ({ day, focusedMin: focused.get(day) ?? 0, summary: text.get(day) ?? null })),
  });
});

/** GET /api/days/:day: what was planned and focused on. The chat itself is not part of the journal. */
days.get("/:day", async (c) => {
  const parsed = dayParam.safeParse(c.req.param("day"));
  if (!parsed.success) return c.json({ error: "invalid_day" }, 400);
  const day = parsed.data;
  const prof = await profileOf(c);
  if (prof === undefined) return c.json({ error: "db_error" }, 500);
  if (prof === null) return c.json({ error: "profile_required" }, 400);
  const { tz } = prof;
  const db = c.get("db");
  const userId = c.get("userId");
  const { start, end } = dayBounds(day, tz);
  const [from, to] = [new Date(start).toISOString(), new Date(end).toISOString()];

  const [plan, sessions] = await Promise.all([
    db.from("plans").select("id").eq("user_id", userId).eq("day", day).eq("status", "approved").order("created_at", { ascending: false }).limit(1).maybeSingle(),
    db.from("focus_sessions").select("goal, actual_min, started_at").eq("user_id", userId).gte("started_at", from).lt("started_at", to).not("ended_at", "is", null).order("started_at"),
  ]);
  if (plan.error || sessions.error) return c.json({ error: "db_error" }, 500);

  const blocks = plan.data ? await loadBlocks(db, userId, plan.data.id as string) : [];
  if (!blocks) return c.json({ error: "db_error" }, 500);
  const taskIds = [...new Set(blocks.map((b) => b.taskId).filter((x): x is string => Boolean(x)))];
  const tasks = taskIds.length ? await db.from("tasks").select("id, status").eq("user_id", userId).in("id", taskIds) : { data: [], error: null };
  if (tasks.error) return c.json({ error: "db_error" }, 500);
  const done = new Set((tasks.data as { id: string; status: string }[]).filter((t) => t.status === "done").map((t) => t.id));

  const list = sessions.data.map((s) => ({ goal: s.goal as string | null, actualMin: s.actual_min as number | null, startedAt: s.started_at as string }));
  return c.json({
    day,
    timezone: tz,
    blocks: blocks.map((b) => ({ ...b, done: b.taskId ? done.has(b.taskId) : false })),
    focusedMin: sumMinutes(list),
    sessions: list,
  });
});

/**
 * DELETE /api/days/:day: forgets one past day. Its chat is erased and its summary is blanked and
 * hidden, so it is never rebuilt. Plans, tasks, focus sessions and reminders stay.
 */
days.delete("/:day", async (c) => {
  const parsed = dayParam.safeParse(c.req.param("day"));
  if (!parsed.success) return c.json({ error: "invalid_day" }, 400);
  const day = parsed.data;
  const prof = await profileOf(c);
  if (prof === undefined) return c.json({ error: "db_error" }, 500);
  if (prof === null) return c.json({ error: "profile_required" }, 400);
  if (day >= localDay(Date.now(), prof.tz)) return c.json({ error: "not_a_past_day" }, 400);
  const db = c.get("db");
  const userId = c.get("userId");
  const { start, end } = dayBounds(day, prof.tz);

  // Hidden first: if erasing the chat fails, pressing Delete again finishes the job.
  const hide = await db.from("daily_summaries").upsert({ user_id: userId, day, summary: "", highlights: [], open_loops: [], hidden: true }, { onConflict: "user_id,day" });
  if (hide.error) return c.json({ error: "db_error" }, 500);
  const gone = await db.from("messages").delete().eq("user_id", userId).gte("created_at", new Date(start).toISOString()).lt("created_at", new Date(end).toISOString());
  if (gone.error) return c.json({ error: "db_error" }, 500);
  await logRun(c.env, settingsRun(userId, "memory", { forgot: `the chat and summary of ${day}` }));
  return c.json({ ok: true });
});
