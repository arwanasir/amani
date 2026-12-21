import { HOUR, MIN, localDay, localToUtc } from "./time";

/**
 * Reads "remind me to call mom at 5pm" / "remind me in 20 minutes to stretch" with plain rules.
 * No model is involved: it costs no model request and cannot make up a time.
 * A bare "at 5" is ambiguous, so we ask instead of guessing.
 */
export type ParsedReminder =
  | { kind: "ok"; what: string; remindAtMs: number }
  | { kind: "ambiguous"; what: string }
  | { kind: "no_time"; what: string };

export const MAX_REMINDER_CHARS = 200;

const REL = /\bin\s+(\d{1,3})\s*(minutes?|mins?|hours?|hrs?|h|m)\b/i;
const ABS = /\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?(?![\d:])/i;

function tidy(s: string): string {
  return s
    .replace(/\btomorrow\b/gi, " ")
    .replace(/\b(please|today|tonight)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:to|that i should|about)\s+/i, "")
    .replace(/\s+(?:at|in|on|by)$/i, "")
    .replace(/[.!,\s]+$/g, "")
    .trim();
}

export function parseReminder(text: string, nowMs: number, tz: string): ParsedReminder | null {
  const t = text.trim();
  const m = /\bremind\s+me\b/i.exec(t);
  if (!m) return null;
  const rest = t.slice(m.index + m[0].length);
  const tomorrow = /\btomorrow\b/i.test(rest);

  const rel = REL.exec(rest);
  if (rel) {
    const n = Number(rel[1]);
    const unit = rel[2]!.toLowerCase();
    const ms = unit.startsWith("h") ? n * HOUR : n * MIN;
    const what = tidy(rest.replace(rel[0], " "));
    if (n < 1 || ms > 24 * HOUR) return { kind: "no_time", what };
    return { kind: "ok", what: what || "that", remindAtMs: nowMs + ms };
  }

  // Absolute time. Require "at", am/pm or a colon so plain numbers ("3 tasks") are not read as times.
  const re = new RegExp(ABS.source, "ig");
  let hit: RegExpExecArray | null = null;
  for (let x = re.exec(rest); x; x = re.exec(rest)) {
    const hasAt = /^at\s/i.test(x[0]);
    if (hasAt || x[3] || x[2]) {
      hit = x;
      break;
    }
  }
  if (!hit) return { kind: "no_time", what: tidy(rest) };

  const what = tidy(rest.replace(hit[0], " "));
  let hour = Number(hit[1]);
  const minute = hit[2] ? Number(hit[2]) : 0;
  const ap = hit[3]?.toLowerCase().replace(/\./g, "");
  if (minute > 59) return { kind: "no_time", what };
  if (ap) {
    if (hour < 1 || hour > 12) return { kind: "no_time", what };
    hour = (hour % 12) + (ap === "pm" ? 12 : 0);
  } else if (hour > 23) {
    return { kind: "no_time", what };
  } else if (hour >= 1 && hour <= 12) {
    // "at 5" or "at 5:30": morning or evening? Do not guess. ("at 14:00" and "at 00:30" are clear.)
    return { kind: "ambiguous", what };
  }

  const today = localDay(nowMs, tz);
  const hhmm = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  let at = localToUtc(today, hhmm, tz);
  if (tomorrow || at <= nowMs) {
    at = localToUtc(localDay(localToUtc(today, "12:00", tz) + 24 * HOUR, tz), hhmm, tz);
  }
  return { kind: "ok", what: what || "that", remindAtMs: at };
}

/** "17:00 today" / "17:00 tomorrow" / "17:00 on 2026-12-24", in the user's timezone. */
export function describeWhen(atMs: number, nowMs: number, tz: string): string {
  const hhmm = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(atMs));
  const d = localDay(atMs, tz);
  const today = localDay(nowMs, tz);
  if (d === today) return `${hhmm} today`;
  if (d === localDay(localToUtc(today, "12:00", tz) + 24 * HOUR, tz)) return `${hhmm} tomorrow`;
  return `${hhmm} on ${d}`;
}
