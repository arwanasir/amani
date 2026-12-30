import type { SupabaseClient } from "@supabase/supabase-js";
import { makeCard } from "./chat-plan";
import { savePlan } from "./day-service";
import type { ParsedTask } from "./intake";
import type { SchedCommitment } from "./scheduler";
import { localDay, localToUtc } from "./time";
import type { Bindings } from "./types";

/**
 * Sample data for the judges' demo account. Everything here is made up, and the app shows a
 * "Sample data" banner for that account. The agent run log is deliberately NOT cleared: it is the
 * record of real runs, and clearing it would also reset the chat limits.
 */

const DAY = 24 * 3_600_000;
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];

const COMMITMENTS = [
  { title: "Lecture", days_of_week: [1, 2, 3, 4, 5], start_time: "10:00", end_time: "11:30" },
  { title: "Lunch", days_of_week: EVERY_DAY, start_time: "12:30", end_time: "13:15" },
  { title: "Gym", days_of_week: [1, 3, 5], start_time: "17:30", end_time: "18:30" },
];

/** Finished tasks: each took longer than estimated, so estimate calibration has something to learn from. */
const PAST = [
  { title: "Lab report draft", estimate: 60, actual: 80, daysAgo: 5 },
  { title: "Review lecture notes", estimate: 30, actual: 40, daysAgo: 4 },
  { title: "Math problem set", estimate: 45, actual: 60, daysAgo: 3 },
  { title: "Email the project supervisor", estimate: 15, actual: 20, daysAgo: 2 },
  { title: "Circuit simulation", estimate: 60, actual: 75, daysAgo: 1 },
];

const WIPE = ["messages", "reminders", "check_ins", "focus_sessions", "plans", "tasks", "day_inputs", "fixed_commitments", "facts", "daily_summaries"];

export async function resetDemoData(env: Bindings, db: SupabaseClient, userId: string, timezone: string, now = Date.now()): Promise<boolean> {
  for (const table of WIPE) {
    const { error } = await db.from(table).delete().eq("user_id", userId); // schedule_blocks go with their plans
    if (error) return false;
  }

  // In the evening the demo day ends at 17:00, so the sample plan is for tomorrow and has room to fit.
  const today = localDay(now, timezone);
  const evening = now >= localToUtc(today, "17:00", timezone);
  const workStart = "07:00";
  const workEnd = evening ? "17:00" : "22:00";
  const planDay = evening ? localDay(localToUtc(today, "12:00", timezone) + DAY, timezone) : today;

  const profile = await db.from("profiles").upsert(
    {
      user_id: userId,
      display_name: "Demo",
      role_type: "student",
      timezone,
      work_start: workStart,
      work_end: workEnd,
      peak_focus: "morning",
      tone: "friendly",
      daily_focus_goal_min: 120,
      autonomy: "ask_first",
      max_nudges_per_day: 4,
      water_every_min: 0,
      memory_from: null,
      blocked_sites: ["instagram.com", "tiktok.com", "snapchat.com"],
    },
    { onConflict: "user_id" },
  );
  if (profile.error) return false;

  const commits = await db.from("fixed_commitments").insert(COMMITMENTS.map((c) => ({ ...c, user_id: userId }))).select("id, title, days_of_week, start_time, end_time");
  if (commits.error) return false;

  for (const p of PAST) {
    const started = now - p.daysAgo * DAY;
    const task = await db
      .from("tasks")
      .insert({ user_id: userId, title: p.title, estimate_min: p.estimate, raw_estimate_min: p.estimate, actual_min: p.actual, status: "done", created_at: new Date(started).toISOString() })
      .select("id")
      .single();
    if (task.error) return false;
    const session = await db.from("focus_sessions").insert({
      user_id: userId,
      task_id: task.data.id,
      goal: p.title,
      planned_min: p.estimate,
      actual_min: p.actual,
      blocked_attempts: p.daysAgo % 3,
      started_at: new Date(started).toISOString(),
      ended_at: new Date(started + p.actual * 60_000).toISOString(),
    });
    if (session.error) return false;
  }

  const due = localDay(localToUtc(planDay, "12:00", timezone) + 2 * DAY, timezone);
  const parsed: ParsedTask[] = [
    { title: "Finish statistics assignment", estimate_min: 60, deadline_date: due, priority: 1, start_time: null },
    { title: "Read chapter 4 for circuits", estimate_min: 45, deadline_date: null, priority: 2, start_time: null },
    { title: "Prepare group presentation slides", estimate_min: 60, deadline_date: due, priority: 2, start_time: null },
    { title: "Reply to the internship email", estimate_min: 15, deadline_date: null, priority: 2, start_time: null },
  ];
  const rawText = parsed.map((t) => t.title).join("; ");
  const scheduled: SchedCommitment[] = commits.data.map((c) => ({
    id: c.id as string,
    title: c.title as string,
    daysOfWeek: c.days_of_week as number[],
    startTime: String(c.start_time).slice(0, 5),
    endTime: String(c.end_time).slice(0, 5),
  }));
  const saved = await savePlan(
    { env, db, userId },
    { profile: { timezone, workStart, workEnd, peakFocus: "morning" }, autonomy: "ask_first", planDay, now, commitments: scheduled },
    { outcome: { kind: "tasks", tasks: parsed }, started: Date.now(), logBase: { userId, kind: "schedule", input: { sampleData: true }, toolCalls: [], model: null, inputTokens: 0, outputTokens: 0, listCostUsd: 0 } },
    rawText,
    parsed,
  );
  if ("fail" in saved) return false;

  const memory = await db.from("facts").insert([
    { user_id: userId, key: "study", value: "Electrical engineering student", category: "person" },
    { user_id: userId, key: "exam", value: "Circuits exam at the end of next month", category: "goal" },
  ]);
  if (memory.error) return false;

  const hello = await db.from("messages").insert({
    user_id: userId,
    role: "agent",
    text: "Hi! This is a demo account with sample data. Here is a sample plan, waiting for your approval. Try \"focus for 5 minutes\", \"remind me to stretch in 2 minutes\", or just tell me how your day is going.",
    chips: ["focus for 5 minutes", "I'm behind"],
    mood: "happy",
    state: { mode: "home", stage: "idle" },
    card: makeCard(saved.body, timezone, rawText),
  });
  return !hello.error;
}
