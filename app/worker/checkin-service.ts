import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { replan } from "./replan";
import type { ReplanTask } from "./replan";
import { logRun } from "./runs";
import type { Block, Priority } from "./scheduler";
import { localDay, localToUtc, planningDay } from "./time";
import type { Bindings } from "./types";

export const checkinInput = z.object({
  status: z.enum(["on_track", "behind", "done_early", "skipped"]),
  note: z.string().trim().max(300).optional(),
  /** The user says they have not started any task yet: passed time is not counted as worked. */
  notStarted: z.boolean().optional(),
  /** Tasks the user ticked as finished. */
  doneTaskIds: z.array(z.uuid()).max(20).default([]),
});
export type CheckinInput = z.infer<typeof checkinInput>;

export type CheckinDeps = { env: Bindings; db: SupabaseClient; userId: string };
export type CheckinResult = { http: number; json: Record<string, unknown> };

/**
 * Records how the day is going. Unless the user is simply on track, it builds a re-plan for the
 * rest of the day, with an explanation of what moved and why. The re-plan is only PROPOSED:
 * the current approved plan stays in force until the user approves it (or, with autonomy "auto",
 * when the re-plan is completely safe: nothing flagged and nothing left over).
 * Used by POST /api/checkins and by the chat.
 */
export async function runCheckin(d: CheckinDeps, input: CheckinInput): Promise<CheckinResult> {
  const started = Date.now();
  const { db, userId, env } = d;
  const { status, note, doneTaskIds, notStarted } = input;

  const { data: prof, error: pe } = await db
    .from("profiles")
    .select("timezone, work_start, work_end, peak_focus, autonomy")
    .eq("user_id", userId)
    .maybeSingle();
  if (pe) return { http: 500, json: { error: "db_error" } };
  if (!prof) return { http: 400, json: { error: "profile_required" } };
  const tz = prof.timezone as string;
  const workStart = String(prof.work_start).slice(0, 5);
  const workEnd = String(prof.work_end).slice(0, 5);

  const now = Date.now();
  const today = localDay(now, tz);
  // After working hours the planning day is tomorrow, so look at both days.
  const planFor = planningDay(tz, workEnd, now);
  const { data: approvedPlans, error: ple } = await db
    .from("plans")
    .select("id, day")
    .eq("user_id", userId)
    .eq("status", "approved")
    .in("day", [...new Set([today, planFor])])
    .order("created_at", { ascending: false });
  if (ple) return { http: 500, json: { error: "db_error" } };

  const plan = (approvedPlans ?? []).find((p) => p.day === today);
  if (!plan) {
    if ((approvedPlans ?? []).length > 0) {
      return {
        http: 409,
        json: { error: "day_not_started", message: "Your approved plan is for tomorrow. Check in once the day starts." },
      };
    }
    return { http: 404, json: { error: "no_approved_plan", message: "There is no approved plan for today to check in on." } };
  }
  const day = today;

  if (now >= localToUtc(day, workEnd, tz)) {
    return { http: 409, json: { error: "day_over", message: "Today's working hours are over." } };
  }

  const { data: rows, error: be } = await db
    .from("schedule_blocks")
    .select("kind, task_id, title, starts_at, ends_at")
    .eq("user_id", userId)
    .eq("plan_id", plan.id);
  if (be) return { http: 500, json: { error: "db_error" } };
  const oldBlocks: Block[] = (rows ?? []).map((b) => ({
    kind: b.kind as Block["kind"],
    taskId: b.task_id as string | null,
    title: (b.title as string | null) ?? (b.kind === "break" ? "Break" : b.kind === "commitment" ? "Fixed commitment" : "Task"),
    startsAt: Date.parse(b.starts_at as string),
    endsAt: Date.parse(b.ends_at as string),
  }));

  const { data: di } = await db
    .from("day_inputs")
    .select("id")
    .eq("user_id", userId)
    .eq("day", day)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const { data: taskRows, error: te } = di
    ? await db
        .from("tasks")
        .select("id, title, estimate_min, deadline, priority, status")
        .eq("user_id", userId)
        .eq("day_input_id", di.id)
    : { data: [], error: null };
  if (te) return { http: 500, json: { error: "db_error" } };
  const tasks: ReplanTask[] = (taskRows ?? []).map((t) => ({
    id: t.id as string,
    title: t.title as string,
    estimateMin: t.estimate_min as number,
    deadline: t.deadline ? Date.parse(t.deadline as string) : null,
    priority: t.priority as Priority,
    done: t.status === "done",
  }));

  const known = new Set(tasks.map((t) => t.id));
  if (doneTaskIds.some((id) => !known.has(id))) return { http: 400, json: { error: "unknown_task" } };

  // Record the check-in first: it is true whatever happens next.
  const { data: checkIn, error: ce } = await db
    .from("check_ins")
    .insert({ user_id: userId, plan_id: plan.id, status, note: note ?? null })
    .select("id")
    .single();
  if (ce || !checkIn) return { http: 500, json: { error: "db_error" } };

  if (doneTaskIds.length > 0) {
    const { error } = await db
      .from("tasks")
      .update({ status: "done" })
      .eq("user_id", userId)
      .in("id", doneTaskIds);
    if (error) return { http: 500, json: { error: "db_error" } };
  }

  if (status === "on_track" && doneTaskIds.length === 0) {
    return { http: 200, json: { checkInId: checkIn.id, replan: null } };
  }

  const result = replan({
    day,
    timezone: tz,
    workStart,
    workEnd,
    peakFocus: prof.peak_focus as "morning" | "afternoon" | "evening",
    now,
    status,
    notStarted,
    oldBlocks,
    tasks,
    doneIds: doneTaskIds,
  });

  const autoApply = prof.autonomy === "auto" && result.autoSafe;
  const { data: newPlan, error: ne } = await db
    .from("plans")
    .insert({
      user_id: userId,
      day,
      status: autoApply ? "approved" : "proposed",
      approved_at: autoApply ? new Date().toISOString() : null,
      flagged: result.flagged,
      explanation: result.explanation,
    })
    .select("id")
    .single();
  if (ne || !newPlan) return { http: 500, json: { error: "db_error" } };

  const { error: ie } = await db.from("schedule_blocks").insert(
    result.blocks.map((b) => ({
      user_id: userId,
      plan_id: newPlan.id,
      task_id: b.taskId,
      kind: b.kind,
      title: b.title,
      starts_at: new Date(b.startsAt).toISOString(),
      ends_at: new Date(b.endsAt).toISOString(),
    })),
  );
  if (ie) {
    await db.from("plans").delete().eq("id", newPlan.id).eq("user_id", userId);
    return { http: 500, json: { error: "db_error" } };
  }

  // Retire older proposals; an auto-applied re-plan also replaces the approved plan it came from.
  await db
    .from("plans")
    .update({ status: "superseded" })
    .eq("user_id", userId)
    .eq("day", day)
    .eq("status", "proposed")
    .neq("id", newPlan.id);
  if (autoApply) {
    await db.from("plans").update({ status: "superseded" }).eq("id", plan.id).eq("user_id", userId);
  }

  await logRun(env, {
    userId,
    kind: "replan",
    status: result.flagged ? "flagged" : "ok",
    input: { status, notStarted: notStarted ?? false, doneTaskIds, day },
    toolCalls: [],
    output: { planId: newPlan.id, autoApplied: autoApply, flagged: result.flagged, unscheduled: result.unscheduled.length },
    model: null, // deterministic: no model call
    inputTokens: 0,
    outputTokens: 0,
    listCostUsd: 0,
    durationMs: Date.now() - started,
  });

  const titles = new Map(tasks.map((t) => [t.id, t.title]));
  return {
    http: 200,
    json: {
      checkInId: checkIn.id,
      replan: {
        planId: newPlan.id,
        day,
        status: autoApply ? "approved" : "proposed",
        autoApplied: autoApply,
        flagged: result.flagged,
        explanation: result.explanation,
        // The chat shows the new plan right in the conversation.
        blocks: result.blocks.map((b) => ({
          kind: b.kind,
          taskId: b.taskId,
          title: b.title,
          startsAt: new Date(b.startsAt).toISOString(),
          endsAt: new Date(b.endsAt).toISOString(),
        })),
        unscheduled: result.unscheduled.map((u) => ({
          taskId: u.taskId,
          title: titles.get(u.taskId) ?? "",
          remainingMin: u.remainingMin,
        })),
      },
    },
  };
}
