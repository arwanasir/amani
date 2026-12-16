import { Hono } from "hono";
import { z } from "zod";
import { requireUser } from "../auth";
import { loadCalibration } from "../calibration-db";
import { runIntake } from "../intake";
import { callModel } from "../llm";
import { buildDayPlan } from "../plan";
import { logRun } from "../runs";
import { OUT_OF_SCOPE_MESSAGES } from "../safety";
import type { SchedCommitment } from "../scheduler";
import { dayOfWeek, planningDay } from "../time";
import type { AppEnv } from "../types";

/** Model calls are a shared free resource (Groq free plan is per organisation): cap per user. */
export const DAILY_INTAKE_CAP = 6;

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const body = z.object({ text: z.string().trim().min(1).max(2000) });

export const day = new Hono<AppEnv>();
day.use(requireUser);

/**
 * POST /api/day  { text }
 * Reads the user's plain-language day, extracts tasks (model), builds and validates a
 * schedule (deterministic code) and stores it as a PROPOSED plan. Nothing is applied
 * until the user approves it.
 */
day.post("/", async (c) => {
  const started = Date.now();
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return c.json({ error: "invalid_json" }, 400);
  }
  const parsedBody = body.safeParse(raw);
  if (!parsedBody.success) return c.json({ error: "invalid_input" }, 400);
  const text = parsedBody.data.text;

  const db = c.get("db");
  const userId = c.get("userId");

  const { data: prof, error: profErr } = await db
    .from("profiles")
    .select("timezone, work_start, work_end, peak_focus, autonomy")
    .eq("user_id", userId)
    .maybeSingle();
  if (profErr) return c.json({ error: "db_error" }, 500);
  if (!prof) return c.json({ error: "profile_required" }, 400);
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
  if (capErr) return c.json({ error: "db_error" }, 500);
  if ((count ?? 0) >= DAILY_INTAKE_CAP) {
    return c.json(
      { error: "daily_limit", message: `Free-tier limit: ${DAILY_INTAKE_CAP} day plans per 24 hours. Try again later.` },
      429,
    );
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
  if (apprErr) return c.json({ error: "db_error" }, 500);
  if (approved && approved.length > 0) {
    return c.json(
      { error: "plan_already_approved", message: "You already approved a plan for this day. Changing it goes through a check-in." },
      409,
    );
  }

  const { data: commitRows, error: commitErr } = await db
    .from("fixed_commitments")
    .select("id, title, days_of_week, start_time, end_time")
    .eq("user_id", userId);
  if (commitErr) return c.json({ error: "db_error" }, 500);
  const commitments: SchedCommitment[] = (commitRows ?? []).map((r) => ({
    id: r.id as string,
    title: r.title as string,
    daysOfWeek: r.days_of_week as number[],
    startTime: String(r.start_time).slice(0, 5),
    endTime: String(r.end_time).slice(0, 5),
  }));

  // The model sees only the text, the date and the timezone: no name, email or user id.
  const intake = await runIntake((req) => callModel(c.env.GROQ_API_KEY, req), {
    text,
    today: planDay,
    weekday: WEEKDAYS[dayOfWeek(planDay)],
    timezone: profile.timezone,
  });

  const usage = intake.calls.reduce(
    (a, k) => ({
      i: a.i + k.inputTokens,
      o: a.o + k.outputTokens,
      cost: k.listCostUsd === null || a.cost === null ? null : a.cost + k.listCostUsd,
    }),
    { i: 0, o: 0, cost: 0 as number | null },
  );
  const models = [...new Set(intake.calls.map((k) => k.model))].join(",") || null;
  const logBase = {
    userId,
    kind: "intake",
    input: { text, day: planDay, timezone: profile.timezone },
    toolCalls: intake.calls,
    model: models,
    inputTokens: usage.i,
    outputTokens: usage.o,
    listCostUsd: usage.cost,
  };

  const outcome = intake.outcome;

  if (outcome.kind === "failed") {
    await logRun(c.env, { ...logBase, status: "failed", output: null, error: outcome.reason, durationMs: Date.now() - started });
    return c.json(
      {
        error: "model_unavailable",
        message: "I couldn't read your day right now. Nothing was changed. Please try again in a moment.",
      },
      502,
    );
  }

  if (outcome.kind === "out_of_scope") {
    await logRun(c.env, {
      ...logBase,
      status: "ok",
      output: { outOfScope: outcome.category },
      durationMs: Date.now() - started,
    });
    return c.json({ outOfScope: { category: outcome.category, message: OUT_OF_SCOPE_MESSAGES[outcome.category] } });
  }

  if (outcome.tasks.length === 0) {
    await logRun(c.env, { ...logBase, status: "ok", output: { tasks: 0 }, durationMs: Date.now() - started });
    return c.json({ noTasks: true, message: "I didn't find any tasks. Tell me what you need to get done today." });
  }

  const calibration = await loadCalibration(db, userId);
  const built = buildDayPlan({ profile, commitments, parsed: outcome.tasks, day: planDay, now, calibration });

  // Store everything. supabase-js has no transaction, so a partial failure is cleaned up below.
  const { data: dayInput, error: e1 } = await db
    .from("day_inputs")
    .insert({ user_id: userId, day: planDay, raw_text: text })
    .select("id")
    .single();
  if (e1 || !dayInput) return c.json({ error: "db_error" }, 500);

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
    if (e2) return c.json({ error: "db_error" }, 500);
  }

  // "auto" applies a new plan only when it is completely safe: nothing flagged, nothing left over.
  const autoApply = prof.autonomy === "auto" && built.autoSafe;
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
  if (e3 || !plan) return c.json({ error: "db_error" }, 500);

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
    return c.json({ error: "db_error" }, 500);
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
    // Same rule as approving by hand: only one approved plan per day.
    await db
      .from("plans")
      .update({ status: "superseded" })
      .eq("user_id", userId)
      .eq("day", planDay)
      .eq("status", "approved")
      .neq("id", plan.id);
  }

  await logRun(c.env, {
    ...logBase,
    status: built.flagged ? "flagged" : "ok",
    output: {
      planId: plan.id,
      tasks: built.tasks.length,
      blocks: built.result.blocks.length,
      flagged: built.flagged,
      autoApplied: autoApply,
    },
    durationMs: Date.now() - started,
  });

  return c.json({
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
  });
});
