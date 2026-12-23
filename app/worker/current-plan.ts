import type { SupabaseClient } from "@supabase/supabase-js";
import { MIN, planningDay } from "./time";

const FALLBACK_TITLE = { task: "Task", break: "Break", commitment: "Fixed commitment" } as const;

/** The blocks of one plan in time order, or null when the query failed. */
export async function loadBlocks(db: SupabaseClient, userId: string, planId: string) {
  const { data, error } = await db
    .from("schedule_blocks")
    .select("id, kind, task_id, title, starts_at, ends_at")
    .eq("user_id", userId)
    .eq("plan_id", planId)
    .order("starts_at");
  if (error) return null;
  return (data ?? []).map((b) => ({
    id: b.id as string,
    kind: b.kind as "task" | "break" | "commitment",
    taskId: b.task_id as string | null,
    title: (b.title as string | null) ?? FALLBACK_TITLE[b.kind as keyof typeof FALLBACK_TITLE],
    startsAt: new Date(b.starts_at as string).toISOString(),
    endsAt: new Date(b.ends_at as string).toISOString(),
  }));
}

/**
 * The newest proposed or approved plan for the day being planned, with its blocks, plus any
 * task that is not fully scheduled (so nothing is ever hidden from the user).
 * Used by GET /api/plans/current and by the chat.
 */
export async function loadCurrentPlan(db: SupabaseClient, userId: string): Promise<{ http: number; json: Record<string, unknown> }> {
  const { data: prof, error: pe } = await db
    .from("profiles")
    .select("timezone, work_end")
    .eq("user_id", userId)
    .maybeSingle();
  if (pe) return { http: 500, json: { error: "db_error" } };
  if (!prof) return { http: 400, json: { error: "profile_required" } };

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
  if (error) return { http: 500, json: { error: "db_error" } };
  const { data: appr } = await db
    .from("plans")
    .select("id")
    .eq("user_id", userId)
    .eq("day", day)
    .eq("status", "approved")
    .limit(1);
  const hasApproved = (appr ?? []).length > 0;
  if (!plan) return { http: 200, json: { day, plan: null, hasApproved } };

  const blocks = await loadBlocks(db, userId, plan.id as string);
  if (!blocks) return { http: 500, json: { error: "db_error" } };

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

  return { http: 200, json: { day, plan, hasApproved, blocks, unscheduled } };
}
