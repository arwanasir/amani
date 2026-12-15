import { Hono } from "hono";
import { z } from "zod";
import { requireUser } from "../auth";
import { MIN, planningDay } from "../time";
import type { AppEnv } from "../types";

export const plans = new Hono<AppEnv>();
plans.use(requireUser);

const FALLBACK_TITLE = { task: "Task", break: "Break", commitment: "Fixed commitment" } as const;

/**
 * GET /api/plans/current
 * The newest proposed or approved plan for the day being planned, with its blocks, plus any
 * task that is not fully scheduled (so nothing is ever hidden from the user).
 */
plans.get("/current", async (c) => {
  const db = c.get("db");
  const userId = c.get("userId");

  const { data: prof, error: pe } = await db
    .from("profiles")
    .select("timezone, work_end")
    .eq("user_id", userId)
    .maybeSingle();
  if (pe) return c.json({ error: "db_error" }, 500);
  if (!prof) return c.json({ error: "profile_required" }, 400);

  const day = planningDay(prof.timezone as string, String(prof.work_end).slice(0, 5), Date.now());

  const { data: plan, error } = await db
    .from("plans")
    .select("id, day, status, flagged, explanation")
    .eq("user_id", userId)
    .eq("day", day)
    .in("status", ["proposed", "approved"])
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) return c.json({ error: "db_error" }, 500);
  const { data: appr } = await db
    .from("plans")
    .select("id")
    .eq("user_id", userId)
    .eq("day", day)
    .eq("status", "approved")
    .limit(1);
  const hasApproved = (appr ?? []).length > 0;
  if (!plan) return c.json({ day, plan: null, hasApproved });

  const { data: rows, error: be } = await db
    .from("schedule_blocks")
    .select("kind, task_id, title, starts_at, ends_at")
    .eq("user_id", userId)
    .eq("plan_id", plan.id)
    .order("starts_at");
  if (be) return c.json({ error: "db_error" }, 500);

  const blocks = (rows ?? []).map((b) => ({
    kind: b.kind as "task" | "break" | "commitment",
    taskId: b.task_id as string | null,
    title: (b.title as string | null) ?? FALLBACK_TITLE[b.kind as keyof typeof FALLBACK_TITLE],
    startsAt: new Date(b.starts_at as string).toISOString(),
    endsAt: new Date(b.ends_at as string).toISOString(),
  }));

  // Tasks from the newest day input that have less scheduled time than their estimate.
  const { data: di } = await db
    .from("day_inputs")
    .select("id")
    .eq("user_id", userId)
    .eq("day", day)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  let unscheduled: { taskId: string; title: string; remainingMin: number }[] = [];
  if (di) {
    const { data: tasks } = await db
      .from("tasks")
      .select("id, title, estimate_min, status")
      .eq("user_id", userId)
      .eq("day_input_id", di.id);
    const scheduled = new Map<string, number>();
    for (const b of blocks) {
      if (b.kind === "task" && b.taskId) {
        scheduled.set(b.taskId, (scheduled.get(b.taskId) ?? 0) + (Date.parse(b.endsAt) - Date.parse(b.startsAt)) / MIN);
      }
    }
    unscheduled = (tasks ?? [])
      .filter((t) => t.status !== "done")
      .map((t) => ({
        taskId: t.id as string,
        title: t.title as string,
        // Estimates are rounded up to 5 minutes by the scheduler, so compare on that grid.
        remainingMin: Math.ceil((t.estimate_min as number) / 5) * 5 - (scheduled.get(t.id as string) ?? 0),
      }))
      .filter((t) => t.remainingMin > 0);
  }

  return c.json({ day, plan, hasApproved, blocks, unscheduled });
});

async function decide(c: import("hono").Context<AppEnv>, status: "approved" | "rejected") {
  const id = c.req.param("id") ?? "";
  if (!z.uuid().safeParse(id).success) return c.json({ error: "invalid_id" }, 400);

  // Only a PROPOSED plan can be decided, and only by its owner (RLS + explicit filter).
  const { data, error } = await c
    .get("db")
    .from("plans")
    .update({ status, ...(status === "approved" ? { approved_at: new Date().toISOString() } : {}) })
    .eq("id", id)
    .eq("user_id", c.get("userId"))
    .eq("status", "proposed")
    .select("id, day");
  if (error) return c.json({ error: "db_error" }, 500);
  if (!data || data.length === 0) return c.json({ error: "not_found_or_not_proposed" }, 404);

  if (status === "approved") {
    // A re-plan replaces the plan it was made from: only one approved plan per day.
    await c
      .get("db")
      .from("plans")
      .update({ status: "superseded" })
      .eq("user_id", c.get("userId"))
      .eq("day", data[0].day)
      .eq("status", "approved")
      .neq("id", id);
  }
  return c.json({ ok: true, status });
}

plans.post("/:id/approve", (c) => decide(c, "approved"));
plans.post("/:id/reject", (c) => decide(c, "rejected"));
