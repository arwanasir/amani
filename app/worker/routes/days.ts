import { Hono } from "hono";
import { z } from "zod";
import { requireUser } from "../auth";
import { loadBlocks } from "../current-plan";
import { dayBounds, sumMinutes } from "../focus-math";
import { localDay } from "../time";
import type { AppEnv } from "../types";

export const days = new Hono<AppEnv>();
days.use(requireUser);

const MAX_DAYS = 30;
const dayParam = z.iso.date();

async function zoneOf(c: import("hono").Context<AppEnv>): Promise<string | null | undefined> {
  const { data, error } = await c.get("db").from("profiles").select("timezone").eq("user_id", c.get("userId")).maybeSingle();
  if (error) return undefined;
  return (data?.timezone as string | undefined) ?? null;
}

/** GET /api/days: past days that have an approved plan or a focus session, newest first. */
days.get("/", async (c) => {
  const tz = await zoneOf(c);
  if (tz === undefined) return c.json({ error: "db_error" }, 500);
  if (tz === null) return c.json({ error: "profile_required" }, 400);
  const db = c.get("db");
  const userId = c.get("userId");
  const today = localDay(Date.now(), tz);

  const [plans, sessions] = await Promise.all([
    db.from("plans").select("day").eq("user_id", userId).eq("status", "approved").lt("day", today).order("day", { ascending: false }).limit(200),
    db.from("focus_sessions").select("started_at, actual_min").eq("user_id", userId).order("started_at", { ascending: false }).limit(500),
  ]);
  if (plans.error || sessions.error) return c.json({ error: "db_error" }, 500);

  const focused = new Map<string, number>();
  for (const s of sessions.data) {
    const day = localDay(Date.parse(s.started_at as string), tz);
    focused.set(day, (focused.get(day) ?? 0) + ((s.actual_min as number | null) ?? 0));
  }
  const all = new Set([...plans.data.map((p) => p.day as string), ...[...focused.keys()].filter((d) => d < today)]);
  return c.json({
    days: [...all].sort().reverse().slice(0, MAX_DAYS).map((day) => ({ day, focusedMin: focused.get(day) ?? 0 })),
  });
});

/** GET /api/days/:day: what was planned, focused on and said on one day. */
days.get("/:day", async (c) => {
  const parsed = dayParam.safeParse(c.req.param("day"));
  if (!parsed.success) return c.json({ error: "invalid_day" }, 400);
  const day = parsed.data;
  const tz = await zoneOf(c);
  if (tz === undefined) return c.json({ error: "db_error" }, 500);
  if (tz === null) return c.json({ error: "profile_required" }, 400);
  const db = c.get("db");
  const userId = c.get("userId");
  const { start, end } = dayBounds(day, tz);
  const [from, to] = [new Date(start).toISOString(), new Date(end).toISOString()];

  const [plan, sessions, messages] = await Promise.all([
    db.from("plans").select("id").eq("user_id", userId).eq("day", day).eq("status", "approved").order("created_at", { ascending: false }).limit(1).maybeSingle(),
    db.from("focus_sessions").select("goal, actual_min, started_at").eq("user_id", userId).gte("started_at", from).lt("started_at", to).not("ended_at", "is", null).order("started_at"),
    db.from("messages").select("id, role, text, created_at").eq("user_id", userId).gte("created_at", from).lt("created_at", to).order("created_at").limit(200),
  ]);
  if (plan.error || sessions.error || messages.error) return c.json({ error: "db_error" }, 500);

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
    messages: messages.data.map((m) => ({ id: m.id as string, role: m.role as "agent" | "user", text: m.text as string, createdAt: m.created_at as string })),
  });
});
