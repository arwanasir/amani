import { Hono } from "hono";
import { requireUser } from "../auth";
import { dayBounds } from "../focus-math";
import { callModel } from "../llm";
import { NO_ACTIVITY_MESSAGE, computeFacts, hasActivity, runPraise } from "../praise";
import type { Tone } from "../praise";
import { logRun } from "../runs";
import { localDay } from "../time";
import type { AppEnv } from "../types";

/** Protects Groq's shared free quota (100 requests a day). */
export const DAILY_PRAISE_CAP = 3;

const TONES: Tone[] = ["friendly", "direct", "gentle"];

export const praise = new Hono<AppEnv>();
praise.use(requireUser);

praise.post("/", async (c) => {
  const db = c.get("db");
  const userId = c.get("userId");
  const started = Date.now();

  const prof = await db
    .from("profiles")
    .select("timezone, daily_focus_goal_min, tone")
    .eq("user_id", userId)
    .maybeSingle();
  if (prof.error) return c.json({ error: "db_error" }, 500);
  if (!prof.data) return c.json({ error: "profile_required" }, 400);
  const tz = prof.data.timezone as string;
  const tone: Tone = TONES.includes(prof.data.tone as Tone) ? (prof.data.tone as Tone) : "friendly";

  const since = new Date(Date.now() - 24 * 3_600_000).toISOString();
  const { count, error: capErr } = await db
    .from("agent_runs")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("kind", "praise")
    .gte("created_at", since);
  if (capErr) return c.json({ error: "db_error" }, 500);
  if ((count ?? 0) >= DAILY_PRAISE_CAP) {
    return c.json(
      { error: "daily_limit", message: `Free-tier limit: ${DAILY_PRAISE_CAP} praise messages per 24 hours. Try again later.` },
      429,
    );
  }

  // Facts come from the database, for today in the user's timezone.
  const day = localDay(Date.now(), tz);
  const { start, end } = dayBounds(day, tz);
  const startIso = new Date(start).toISOString();
  const endIso = new Date(end).toISOString();
  const [sessions, tasks] = await Promise.all([
    db
      .from("focus_sessions")
      .select("actual_min, blocked_attempts")
      .eq("user_id", userId)
      .gte("started_at", startIso)
      .lt("started_at", endIso),
    db.from("tasks").select("status").eq("user_id", userId).gte("created_at", startIso).lt("created_at", endIso),
  ]);
  if (sessions.error || tasks.error) return c.json({ error: "db_error" }, 500);

  const facts = computeFacts({
    sessions: (sessions.data as { actual_min: number | null; blocked_attempts: number }[]).map((s) => ({
      actualMin: s.actual_min,
      blockedAttempts: s.blocked_attempts,
    })),
    goalMin: prof.data.daily_focus_goal_min as number,
    tasks: tasks.data as { status: string }[],
  });

  const base = { userId, kind: "praise", input: { day, tone, facts } };

  if (!hasActivity(facts)) {
    // Nothing to celebrate: no model call.
    await logRun(c.env, {
      ...base,
      status: "ok",
      toolCalls: [],
      output: { source: "none", message: NO_ACTIVITY_MESSAGE },
      model: null,
      inputTokens: 0,
      outputTokens: 0,
      listCostUsd: 0,
      durationMs: Date.now() - started,
    });
    return c.json({ message: NO_ACTIVITY_MESSAGE, source: "none", facts });
  }

  const result = await runPraise((req) => callModel(c.env.GROQ_API_KEY, req), facts, tone);
  const usage = result.calls.reduce(
    (a, k) => ({
      i: a.i + k.inputTokens,
      o: a.o + k.outputTokens,
      cost: k.listCostUsd === null || a.cost === null ? null : a.cost + k.listCostUsd,
    }),
    { i: 0, o: 0, cost: 0 as number | null },
  );
  await logRun(c.env, {
    ...base,
    status: result.source === "model" ? "ok" : "flagged",
    toolCalls: result.calls,
    output: { source: result.source, message: result.message },
    model: [...new Set(result.calls.map((k) => k.model))].join(",") || null,
    inputTokens: usage.i,
    outputTokens: usage.o,
    listCostUsd: usage.cost,
    durationMs: Date.now() - started,
  });
  return c.json({ message: result.message, source: result.source, facts });
});
