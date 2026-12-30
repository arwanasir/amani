import type { SupabaseClient } from "@supabase/supabase-js";
import { loadCalibration } from "./calibration-db";
import { runIntake } from "./intake";
import type { IntakeOutcome, ModelCaller, ParsedTask } from "./intake";
import { callModel } from "./llm";
import { buildDayPlan } from "./plan";
import { loadTypicalFocus } from "./reality";
import { logRun } from "./runs";
import type { RunRecord } from "./runs";
import { OUT_OF_SCOPE_MESSAGES } from "./safety";
import type { SchedCommitment } from "./scheduler";
import { dayOfWeek, planningDay } from "./time";
import type { Bindings } from "./types";

/**
 * "Plan my day", shared by the Plan tab (POST /api/day) and the chat.
 * Three steps so the chat can ask a follow-up between reading and planning:
 *   prepareDay -> extractDay (model, language only) -> savePlan (deterministic code).
 * Every step returns either { fail } (an HTTP-style error to show) or its result.
 */

/** Model calls are a shared free resource (Groq free plan is per organisation): cap per user. */
export const DAILY_INTAKE_CAP = 6;
/** Several judges share the one demo account. */
export const DEMO_INTAKE_CAP = 20;

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export type Deps = {
  env: Bindings;
  db: SupabaseClient;
  userId: string;
  /** The judges' demo account. */
  demo?: boolean;
  /** Replaces the real model call (tests only). */
  call?: ModelCaller;
};
export type Fail = { status: number; body: Record<string, unknown> };

type Prep = {
  profile: { timezone: string; workStart: string; workEnd: string; peakFocus: "morning" | "afternoon" | "evening" };
  autonomy: string;
  planDay: string;
  now: number;
  commitments: SchedCommitment[];
};

export async function prepareDay(d: Deps): Promise<{ fail: Fail } | { prep: Prep }> {
  const { db, userId } = d;
  const { data: prof, error: profErr } = await db
    .from("profiles")
    .select("timezone, work_start, work_end, peak_focus, autonomy")
    .eq("user_id", userId)
    .maybeSingle();
  if (profErr) return { fail: { status: 500, body: { error: "db_error" } } };
  if (!prof) return { fail: { status: 400, body: { error: "profile_required" } } };
  const profile = {
    timezone: prof.timezone as string,
    workStart: String(prof.work_start).slice(0, 5),
    workEnd: String(prof.work_end).slice(0, 5),
    peakFocus: prof.peak_focus as "morning" | "afternoon" | "evening",
  };

  // Per-user daily cap, counted from the run log (users can read their own runs).
  const since = new Date(Date.now() - 24 * 3_600_000).toISOString();
  const { count, error: capErr } = await db
    .from("agent_runs")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("kind", "intake")
    .gte("created_at", since);
  if (capErr) return { fail: { status: 500, body: { error: "db_error" } } };
  const cap = d.demo ? DEMO_INTAKE_CAP : DAILY_INTAKE_CAP;
  if ((count ?? 0) >= cap) {
    return {
      fail: {
        status: 429,
        body: { error: "daily_limit", message: `Free-tier limit: ${cap} day plans per 24 hours. Try again later.` },
      },
    };
  }

  // Plan today, or tomorrow when today's working hours are already over.
  const now = Date.now();
  const planDay = planningDay(profile.timezone, profile.workEnd, now);

  const { data: approved, error: apprErr } = await db
    .from("plans")
    .select("id")
    .eq("user_id", userId)
    .eq("day", planDay)
    .eq("status", "approved")
    .limit(1);
  if (apprErr) return { fail: { status: 500, body: { error: "db_error" } } };
  if (approved && approved.length > 0) {
    return {
      fail: {
        status: 409,
        body: { error: "plan_already_approved", message: "You already approved a plan for this day. Changing it goes through a check-in." },
      },
    };
  }

  const { data: commitRows, error: commitErr } = await db
    .from("fixed_commitments")
    .select("id, title, days_of_week, start_time, end_time")
    .eq("user_id", userId);
  if (commitErr) return { fail: { status: 500, body: { error: "db_error" } } };
  const commitments: SchedCommitment[] = (commitRows ?? []).map((r) => ({
    id: r.id as string,
    title: r.title as string,
    daysOfWeek: r.days_of_week as number[],
    startTime: String(r.start_time).slice(0, 5),
    endTime: String(r.end_time).slice(0, 5),
  }));

  return { prep: { profile, autonomy: prof.autonomy as string, planDay, now, commitments } };
}

type LogBase = Omit<RunRecord, "status" | "output" | "error" | "durationMs">;
export type Extracted = { outcome: IntakeOutcome; logBase: LogBase; started: number };

/** The model reads the text. It sees only the text, the date and the timezone: no name, email or id. */
export async function extractDay(d: Deps, prep: Prep, text: string): Promise<Extracted> {
  const started = Date.now();
  const intake = await runIntake(d.call ?? ((req) => callModel(d.env.GROQ_API_KEY, req)), {
    text,
    today: prep.planDay,
    weekday: WEEKDAYS[dayOfWeek(prep.planDay)],
    timezone: prep.profile.timezone,
  });
  const usage = intake.calls.reduce(
    (a, k) => ({
      i: a.i + k.inputTokens,
      o: a.o + k.outputTokens,
      cost: k.listCostUsd === null || a.cost === null ? null : a.cost + k.listCostUsd,
    }),
    { i: 0, o: 0, cost: 0 as number | null },
  );
  return {
    outcome: intake.outcome,
    started,
    logBase: {
      userId: d.userId,
      kind: "intake",
      input: { text, day: prep.planDay, timezone: prep.profile.timezone },
      toolCalls: intake.calls,
      model: [...new Set(intake.calls.map((k) => k.model))].join(",") || null,
      inputTokens: usage.i,
      outputTokens: usage.o,
      listCostUsd: usage.cost,
    },
  };
}

export type NotTasks =
  | { kind: "failed"; fail: Fail }
  | { kind: "out_of_scope"; body: { outOfScope: { category: string; message: string } } }
  | { kind: "no_tasks"; body: { noTasks: true; message: string } };

/** Logs and answers the cases where the model did not give us tasks. Returns null when it did. */
export async function handleNonTasks(d: Deps, ex: Extracted): Promise<NotTasks | null> {
  const o = ex.outcome;
  const dur = Date.now() - ex.started;
  if (o.kind === "failed") {
    await logRun(d.env, { ...ex.logBase, status: "failed", output: null, error: o.reason, durationMs: dur });
    return {
      kind: "failed",
      fail: {
        status: 502,
        body: { error: "model_unavailable", message: "I couldn't read your day right now. Nothing was changed. Please try again in a moment." },
      },
    };
  }
  if (o.kind === "out_of_scope") {
    await logRun(d.env, { ...ex.logBase, status: "ok", output: { outOfScope: o.category }, durationMs: dur });
    return { kind: "out_of_scope", body: { outOfScope: { category: o.category, message: OUT_OF_SCOPE_MESSAGES[o.category] } } };
  }
  if (o.tasks.length === 0) {
    await logRun(d.env, { ...ex.logBase, status: "ok", output: { tasks: 0 }, durationMs: dur });
    return { kind: "no_tasks", body: { noTasks: true, message: "I didn't find any tasks. Tell me what you need to get done today." } };
  }
  return null;
}

/** The chat reads tasks first and may ask a follow-up before planning: log that read as its own run. */
export async function logExtractOnly(d: Deps, ex: Extracted, tasks: number): Promise<void> {
  await logRun(d.env, { ...ex.logBase, status: "ok", output: { tasks, followUp: true }, durationMs: Date.now() - ex.started });
}

export type PlanBody = {
  plan: { id: string; day: string; status: "proposed" | "approved"; flagged: boolean; explanation: string | null };
  blocks: { kind: string; taskId: string | null; title: string; startsAt: string; endsAt: string }[];
  unscheduled: { taskId: string; title: string; remainingMin: number; reason?: string }[];
  autoApplied: boolean;
};

/** Deterministic part: build and validate the schedule, store everything, apply per autonomy. */
export async function savePlan(
  d: Deps,
  prep: Prep,
  ex: Extracted,
  rawText: string,
  tasks: ParsedTask[],
): Promise<{ fail: Fail } | { body: PlanBody }> {
  const { db, userId, env } = d;
  const { profile, commitments, planDay, now } = prep;

  const calibration = await loadCalibration(db, userId);
  const typicalFocusMin = await loadTypicalFocus(db, userId, profile.timezone, now);
  const built = buildDayPlan({ profile, commitments, parsed: tasks, day: planDay, now, calibration, typicalFocusMin });

  // supabase-js has no transaction, so a partial failure is cleaned up below.
  const { data: dayInput, error: e1 } = await db
    .from("day_inputs")
    .insert({ user_id: userId, day: planDay, raw_text: rawText })
    .select("id")
    .single();
  if (e1 || !dayInput) return { fail: { status: 500, body: { error: "db_error" } } };

  if (built.tasks.length > 0) {
    const { error: e2 } = await db.from("tasks").insert(
      built.tasks.map((t) => ({
        id: t.id,
        user_id: userId,
        day_input_id: dayInput.id,
        title: t.title,
        estimate_min: t.estimateMin,
        raw_estimate_min: t.rawEstimateMin,
        deadline: t.deadline === null ? null : new Date(t.deadline).toISOString(),
        priority: t.priority,
        status: "scheduled",
      })),
    );
    if (e2) return { fail: { status: 500, body: { error: "db_error" } } };
  }

  // "auto" applies a new plan only when it is completely safe: nothing flagged, nothing left over.
  const autoApply = prep.autonomy === "auto" && built.autoSafe;
  const { data: plan, error: e3 } = await db
    .from("plans")
    .insert({
      user_id: userId,
      day: planDay,
      status: autoApply ? "approved" : "proposed",
      approved_at: autoApply ? new Date().toISOString() : null,
      flagged: built.flagged,
      explanation: built.explanation,
    })
    .select("id")
    .single();
  if (e3 || !plan) return { fail: { status: 500, body: { error: "db_error" } } };

  const { error: e4 } = await db.from("schedule_blocks").insert(
    built.result.blocks.map((b) => ({
      user_id: userId,
      plan_id: plan.id,
      task_id: b.taskId,
      kind: b.kind,
      title: b.title,
      starts_at: new Date(b.startsAt).toISOString(),
      ends_at: new Date(b.endsAt).toISOString(),
    })),
  );
  if (e4) {
    await db.from("plans").delete().eq("id", plan.id).eq("user_id", userId); // blocks cascade
    return { fail: { status: 500, body: { error: "db_error" } } };
  }

  // The new plan is fully saved: now retire earlier proposals for the same day.
  await db
    .from("plans")
    .update({ status: "superseded" })
    .eq("user_id", userId)
    .eq("day", planDay)
    .eq("status", "proposed")
    .neq("id", plan.id);
  if (autoApply) {
    await db
      .from("plans")
      .update({ status: "superseded" })
      .eq("user_id", userId)
      .eq("day", planDay)
      .eq("status", "approved")
      .neq("id", plan.id);
  }

  await logRun(env, {
    ...ex.logBase,
    status: built.flagged ? "flagged" : "ok",
    output: {
      planId: plan.id,
      tasks: built.tasks.length,
      blocks: built.result.blocks.length,
      flagged: built.flagged,
      autoApplied: autoApply,
    },
    durationMs: Date.now() - ex.started,
  });

  return {
    body: {
      plan: { id: plan.id, day: planDay, status: autoApply ? "approved" : "proposed", flagged: built.flagged, explanation: built.explanation },
      blocks: built.result.blocks.map((b) => ({
        kind: b.kind,
        taskId: b.taskId,
        title: b.title,
        startsAt: new Date(b.startsAt).toISOString(),
        endsAt: new Date(b.endsAt).toISOString(),
      })),
      unscheduled: built.result.unscheduled.map((u) => ({
        taskId: u.taskId,
        title: built.titles.get(u.taskId) ?? "",
        remainingMin: u.remainingMin,
        reason: u.reason,
      })),
      autoApplied: autoApply,
    },
  };
}
