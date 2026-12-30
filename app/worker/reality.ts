import type { SupabaseClient } from "@supabase/supabase-js";
import { localDay } from "./time";

/**
 * The reality check: compares a new plan with what the user actually timed in focus sessions on
 * recent days, and says so before they approve it. Pure maths on logged data: no model, so it cannot
 * invent a number. It only suggests; it never moves or drops anything.
 */

export const REALITY_PREFIX = "Reality check:";
const LOOKBACK_DAYS = 14;
/** Fewer days than this is not a pattern, so nothing is said. */
const MIN_DAYS = 3;
const HOUR = 3_600_000;

export type PlannedTask = { title: string; min: number; priority: number; deadline: number | null };

const mins = (n: number) => (n >= 60 ? `${Math.floor(n / 60)}h${n % 60 ? ` ${n % 60}m` : ""}` : `${n}m`);

/** The middle value of the focus time per day, over days that had any. Null when there are too few. */
export function typicalFocusMin(perDay: number[]): number | null {
  const days = perDay.filter((m) => m > 0).sort((a, b) => a - b);
  if (days.length < MIN_DAYS) return null;
  const mid = Math.floor(days.length / 2);
  return Math.round(days.length % 2 ? days[mid]! : (days[mid - 1]! + days[mid]!) / 2);
}

/** Null when the plan is about what the user usually manages, or when we do not know. */
export function realityLine(tasks: PlannedTask[], typicalMin: number | null, planDayEnd: number): string | null {
  if (typicalMin === null) return null;
  const planned = Math.round(tasks.reduce((a, t) => a + t.min, 0));
  if (planned <= typicalMin * 1.25 || planned - typicalMin < 30) return null;
  const facts = `${REALITY_PREFIX} this plan has ${mins(planned)} of tasks. On a typical recent day you timed ${mins(typicalMin)} in focus sessions.`;
  // Never suggest leaving something due within 24 hours of the planned day.
  const spare = tasks.filter((t) => t.deadline === null || t.deadline > planDayEnd + 24 * HOUR);
  if (tasks.length < 2) return facts;
  const pick = [...spare].sort((a, b) => b.priority - a.priority || b.min - a.min)[0];
  return pick
    ? `${facts} If something has to give, I'd leave "${pick.title}" (${mins(Math.round(pick.min))}, ${pick.deadline === null ? "no deadline given" : "its deadline is further off"}) for another day.`
    : `${facts} Everything here is due soon, so I'm not suggesting you drop any of it.`;
}

/** Minutes per earlier day. A failed read means no reality check, never a failed plan. */
export async function loadTypicalFocus(db: SupabaseClient, userId: string, timezone: string, now: number): Promise<number | null> {
  const { data, error } = await db
    .from("focus_sessions")
    .select("started_at, actual_min")
    .eq("user_id", userId)
    .gte("started_at", new Date(now - LOOKBACK_DAYS * 24 * HOUR).toISOString())
    .limit(500);
  if (error) return null;
  const today = localDay(now, timezone);
  const perDay = new Map<string, number>();
  for (const s of data) {
    const day = localDay(Date.parse(s.started_at as string), timezone);
    if (day < today) perDay.set(day, (perDay.get(day) ?? 0) + ((s.actual_min as number | null) ?? 0));
  }
  return typicalFocusMin([...perDay.values()]);
}
