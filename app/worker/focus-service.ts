import type { SupabaseClient } from "@supabase/supabase-js";

/** Starting a focus session, shared by the Focus tab (POST /api/focus/start) and the chat. */
export const FOCUS_COLUMNS = "id, task_id, goal, planned_min, started_at, ended_at, actual_min, blocked_attempts";
export const MIN_FOCUS_MIN = 5;
export const MAX_FOCUS_MIN = 240;

export type StartResult =
  | { ok: true; row: unknown }
  | { ok: false; error: "session_active" | "unknown_task" | "db_error" };

export async function startFocusSession(
  db: SupabaseClient,
  userId: string,
  input: { taskId?: string; goal?: string; plannedMin: number },
): Promise<StartResult> {
  const active = await db.from("focus_sessions").select("id").eq("user_id", userId).is("ended_at", null).limit(1);
  if (active.error) return { ok: false, error: "db_error" };
  if (active.data.length > 0) return { ok: false, error: "session_active" };

  if (input.taskId) {
    const t = await db.from("tasks").select("id").eq("id", input.taskId).eq("user_id", userId).maybeSingle();
    if (t.error) return { ok: false, error: "db_error" };
    if (!t.data) return { ok: false, error: "unknown_task" };
  }

  const { data, error } = await db
    .from("focus_sessions")
    .insert({
      user_id: userId,
      task_id: input.taskId ?? null,
      goal: input.goal || null,
      planned_min: input.plannedMin,
      started_at: new Date().toISOString(), // server time, never the client's
    })
    .select(FOCUS_COLUMNS)
    .single();
  if (error) return { ok: false, error: "db_error" };
  return { ok: true, row: data };
}
