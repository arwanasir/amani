import type { SupabaseClient } from "@supabase/supabase-js";
import { loadBlocks } from "./current-plan";
import { dayBounds } from "./focus-math";
import { logRun, ruleRun } from "./runs";
import { localDay } from "./time";
import type { Bindings } from "./types";

/**
 * Amani's memory of past days. A summary is built by code from what was logged (the approved plan,
 * task statuses, focus sessions), so it cannot invent anything and costs no model request.
 * It is written lazily, on the first open of a later day. A deleted day stays as a hidden row, and
 * days before profiles.memory_from are never built, so neither comes back.
 */

export const LOOKBACK_DAYS = 7;
export const MAX_SUMMARY_WORDS = 120;
const MAX_NAMED = 5;
const MAX_TITLE = 60;

export type DayData = { tasks: { title: string; done: boolean }[]; sessionMin: number[] };
export type DaySummary = { day: string; summary: string; highlights: string[]; openLoops: string[] };

export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 24 * 3_600_000).toISOString().slice(0, 10);

/** "A, B and C", with "and 2 more" past the limit. */
function names(titles: string[]): string {
  const shown = titles.slice(0, MAX_NAMED);
  if (titles.length > MAX_NAMED) return `${shown.join(", ")} and ${titles.length - MAX_NAMED} more`;
  return shown.length < 2 ? (shown[0] ?? "") : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
}

/** Null when the day has nothing worth remembering. */
export function buildSummary(day: string, data: DayData): DaySummary | null {
  const clip = (t: string) => t.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE);
  const done = [...new Set(data.tasks.filter((t) => t.done).map((t) => clip(t.title)))];
  const open = [...new Set(data.tasks.filter((t) => !t.done).map((t) => clip(t.title)))].filter((t) => !done.includes(t));
  const sessions = data.sessionMin.filter((m) => m > 0);
  const focused = sessions.reduce((a, b) => a + b, 0);
  if (done.length === 0 && open.length === 0 && focused === 0) return null;

  const highlights = [
    ...(focused > 0 ? [`focused for ${focused} min`] : []),
    ...(done.length ? [`finished ${names(done)}`] : []),
  ];
  const text = [
    focused > 0 ? `Focused ${focused} min in ${sessions.length} ${sessions.length === 1 ? "session" : "sessions"}.` : "No focus sessions.",
    done.length ? `Finished: ${names(done)}.` : "",
    open.length ? `Still open: ${names(open)}.` : "",
  ].filter(Boolean).join(" ");
  const words = text.split(" ");
  return { day, summary: words.length > MAX_SUMMARY_WORDS ? words.slice(0, MAX_SUMMARY_WORDS).join(" ") : text, highlights, openLoops: open };
}

const whenWord = (day: string, today: string) =>
  day === addDays(today, -1) ? "Yesterday" : `On ${new Intl.DateTimeFormat("en-GB", { weekday: "long", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`))}`;

export function openLoopLine(s: DaySummary, today: string): string {
  if (s.openLoops.length === 0) return "";
  const when = whenWord(s.day, today);
  return `Still open from ${when === "Yesterday" ? "yesterday" : when.slice(3)}: ${names(s.openLoops)}.`;
}

/** What the morning greeting says about the last day that has a summary. */
export function recapLine(s: DaySummary, today: string): string {
  const did = s.highlights.length ? `${whenWord(s.day, today)} you ${s.highlights.join(" and ")}.` : "";
  return [did, openLoopLine(s, today)].filter(Boolean).join(" ");
}

type Deps = { env: Bindings; db: SupabaseClient; userId: string; tz: string; now: number };

async function loadDay(d: Deps, day: string, planId: string | undefined): Promise<DayData | null> {
  const { start, end } = dayBounds(day, d.tz);
  const sessions = await d.db
    .from("focus_sessions")
    .select("actual_min")
    .eq("user_id", d.userId)
    .gte("started_at", new Date(start).toISOString())
    .lt("started_at", new Date(end).toISOString());
  if (sessions.error) return null;
  const blocks = planId ? await loadBlocks(d.db, d.userId, planId) : [];
  if (!blocks) return null;
  const planned = blocks.filter((b) => b.kind === "task" && b.taskId);
  const ids = [...new Set(planned.map((b) => b.taskId!))];
  const tasks = ids.length ? await d.db.from("tasks").select("id, status").eq("user_id", d.userId).in("id", ids) : { data: [], error: null };
  if (tasks.error) return null;
  const status = new Map((tasks.data as { id: string; status: string }[]).map((t) => [t.id, t.status]));
  return {
    // A dropped task is neither finished nor waiting.
    tasks: planned.filter((b) => status.get(b.taskId!) !== "dropped").map((b) => ({ title: b.title, done: status.get(b.taskId!) === "done" })),
    sessionMin: sessions.data.map((s) => (s.actual_min as number | null) ?? 0),
  };
}

/**
 * Writes any missing summaries for the last week. Failures are silent and retried next time:
 * memory is a bonus, and opening the chat must never depend on it.
 */
export async function ensureSummaries(d: Deps): Promise<void> {
  const today = localDay(d.now, d.tz);
  const prof = await d.db.from("profiles").select("memory_from").eq("user_id", d.userId).maybeSingle();
  if (prof.error) return;
  const memoryFrom = (prof.data?.memory_from as string | null) ?? "";
  const days = Array.from({ length: LOOKBACK_DAYS }, (_, i) => addDays(today, -(i + 1))).filter((day) => day >= memoryFrom);
  if (days.length === 0) return;

  const [have, plans] = await Promise.all([
    d.db.from("daily_summaries").select("day").eq("user_id", d.userId).in("day", days),
    d.db.from("plans").select("id, day").eq("user_id", d.userId).eq("status", "approved").in("day", days).order("created_at"),
  ]);
  if (have.error || plans.error) return;
  const known = new Set(have.data.map((r) => r.day as string));
  const planOf = new Map(plans.data.map((p) => [p.day as string, p.id as string])); // the newest approved plan wins

  const rows: Record<string, unknown>[] = [];
  for (const day of days.filter((x) => !known.has(x))) {
    const data = await loadDay(d, day, planOf.get(day));
    const s = data && buildSummary(day, data);
    if (s) rows.push({ user_id: d.userId, day, summary: s.summary, highlights: s.highlights, open_loops: s.openLoops });
  }
  if (rows.length === 0) return;
  const { error } = await d.db.from("daily_summaries").upsert(rows, { onConflict: "user_id,day", ignoreDuplicates: true });
  if (!error) await logRun(d.env, ruleRun(d.userId, "summary", { days: rows.length }, { summarised: rows.map((r) => r.day) }));
}

/** The newest visible summaries before today, newest first. Empty on any failure. */
export async function recentSummaries(db: SupabaseClient, userId: string, today: string, limit: number): Promise<DaySummary[]> {
  const { data, error } = await db
    .from("daily_summaries")
    .select("day, summary, highlights, open_loops")
    .eq("user_id", userId)
    .eq("hidden", false)
    .lt("day", today)
    .gte("day", addDays(today, -LOOKBACK_DAYS))
    .order("day", { ascending: false })
    .limit(limit);
  if (error) return [];
  return data.map((r) => ({ day: r.day as string, summary: r.summary as string, highlights: r.highlights as string[], openLoops: r.open_loops as string[] }));
}
