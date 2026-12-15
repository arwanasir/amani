import { HOUR, MIN, localDay, localToUtc } from "./time";

/** Longest session we will ever record. Limits the damage of a session left open overnight. */
export const MAX_SESSION_MIN = 720;

/** Whole minutes between two instants, rounded, clamped to 0..MAX_SESSION_MIN. */
export function elapsedMin(startMs: number, endMs: number): number {
  const m = Math.round((endMs - startMs) / MIN);
  return Math.min(MAX_SESSION_MIN, Math.max(0, m));
}

/** Total of finished sessions. Sessions still running (null) do not count yet. */
export function sumMinutes(sessions: { actualMin: number | null }[]): number {
  return sessions.reduce((n, s) => n + (s.actualMin ?? 0), 0);
}

/** [start, end) of a local calendar day in UTC milliseconds (DST-safe). */
export function dayBounds(day: string, tz: string): { start: number; end: number } {
  const start = localToUtc(day, "00:00", tz);
  // 36 h after local midnight is always inside the next local day, even on a 23 or 25 hour day.
  const nextDay = localDay(start + 36 * HOUR, tz);
  return { start, end: localToUtc(nextDay, "00:00", tz) };
}
