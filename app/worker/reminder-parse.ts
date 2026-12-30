import { HOUR, MIN, localDay, localToUtc } from "./time";

/**
 * Reads "remind me to call mom at 5pm" / "remind me in 20 minutes to stretch" with plain rules.
 * No model is involved: it costs no model request and cannot make up a time.
 * A bare "at 5" is ambiguous, so we ask instead of guessing.
 */
export type ParsedReminder =
  | { kind: "ok"; what: string; remindAtMs: number }
  | { kind: "ambiguous"; what: string; pending: PendingReminder }
  | { kind: "no_time"; what: string };

export const MAX_REMINDER_CHARS = 200;

/** A reminder waiting for "am or pm?". `day` is set only when the user named the day (tomorrow). */
export type PendingReminder = { what: string; hour: number; minute: number; day: string | null };

const nextDay = (day: string, tz: string) => localDay(localToUtc(day, "12:00", tz) + 24 * HOUR, tz);
const clockText = (h: number, m: number) => `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;

const MERIDIEM = /^\s*(?:at\s+)?(?:(\d{1,2})(?::([0-5]\d))?\s*)?(?:(?:in the\s+)?(morning|evening|afternoon)|(am|pm|a\.m\.|p\.m\.))(?:\s+please)?\s*[.!]?\s*$/i;

/** Completes a pending reminder from a short answer like "am", "9pm" or "in the morning". Rules only. */
export function resolveMeridiem(text: string, p: PendingReminder, nowMs: number, tz: string): { what: string; remindAtMs: number } | null {
  const m = MERIDIEM.exec(text);
  if (!m) return null;
  const pm = m[3] ? m[3].toLowerCase() !== "morning" : m[4]!.toLowerCase().startsWith("p");
  const hour = m[1] ? Number(m[1]) : p.hour;
  const minute = m[1] ? Number(m[2] ?? 0) : p.minute;
  if (hour < 1 || hour > 12) return null;
  const at24 = clockText((hour % 12) + (pm ? 12 : 0), minute);
  let day = p.day ?? localDay(nowMs, tz);
  if (localToUtc(day, at24, tz) <= nowMs) day = nextDay(day, tz);
  return { what: p.what || "that", remindAtMs: localToUtc(day, at24, tz) };
}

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
    const day = tomorrow ? nextDay(localDay(nowMs, tz), tz) : null;
    return { kind: "ambiguous", what, pending: { what, hour, minute, day } };
  }

  const today = localDay(nowMs, tz);
  const hhmm = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  let at = localToUtc(today, hhmm, tz);
  if (tomorrow || at <= nowMs) {
    at = localToUtc(localDay(localToUtc(today, "12:00", tz) + 24 * HOUR, tz), hhmm, tz);
  }
  return { kind: "ok", what: what || "that", remindAtMs: at };
}

/** How many separate times a text names ("in 10 minutes", "at 5pm"). */
function countTimes(s: string): number {
  const rel = s.match(new RegExp(REL.source, "ig")) ?? [];
  const left = rel.reduce((t, x) => t.replace(x, " "), s);
  const abs = [...left.matchAll(new RegExp(ABS.source, "ig"))].filter((x) => /^at\s/i.test(x[0]) || x[2] || x[3]);
  return rel.length + abs.length;
}

/**
 * "stretch in 10 minutes and call Abel in 2 hours": one reminder for each time.
 * Returns null for zero or one time, so parseReminder handles those. "unclear" means there are several
 * times but we cannot be sure which words belong to which, so nothing should be set.
 */
export function parseReminders(text: string, nowMs: number, tz: string): { what: string; remindAtMs: number }[] | "unclear" | null {
  const m = /\bremind\s+me\b/i.exec(text);
  if (!m) return null;
  const rest = text.slice(m.index + m[0].length).trim();
  if (countTimes(rest) < 2) return null;

  // Cut at "and" / "then" / commas, then give a piece without a time back to its neighbour.
  const pieces = rest.split(/(\s*(?:,\s*(?:and\s+|then\s+)?|\band\s+then\b|\band\s+also\b|\band\b|\bthen\b)\s*(?:remind\s+me\s+)?)/i);
  const parts: string[] = [];
  let waiting = "";
  let timeFirst = false; // "in 5 minutes to stretch and drink water": later words belong to the earlier time
  for (let i = 0; i < pieces.length; i += 2) {
    const piece = waiting + pieces[i]!;
    if (countTimes(piece) > 0) {
      parts.push(piece);
      waiting = "";
      timeFirst = /^(?:tomorrow\s+|today\s+)?(?:in|at)\s+\d/i.test(piece.trim());
    } else if (timeFirst) parts[parts.length - 1] += (pieces[i - 1] ?? "") + pieces[i]!;
    else waiting = piece + (pieces[i + 1] ?? "");
  }
  if (waiting || parts.length < 2) return "unclear";

  const tomorrow = /\btomorrow\b/i.test(parts[0]!);
  const out: { what: string; remindAtMs: number }[] = [];
  for (const part of parts) {
    if (countTimes(part) !== 1) return "unclear";
    // "tomorrow ... at 8am and ... at 9am": the day carries on to the later times.
    const carry = tomorrow && !REL.test(part) && !/\b(tomorrow|today|tonight)\b/i.test(part);
    const r = parseReminder(`remind me ${part}${carry ? " tomorrow" : ""}`, nowMs, tz);
    if (r?.kind !== "ok") return "unclear";
    out.push({ what: r.what, remindAtMs: r.remindAtMs });
  }
  return out;
}

const NUMBER = "(?:\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)";
const TIME_CUE = new RegExp(
  `\\b(?:at|in|by|around|after|before)\\s+${NUMBER}\\b|\\b\\d{1,2}(?::\\d{2}|\\s*(?:am|pm|a\\.m|p\\.m|h|hrs?|m|mins?)\\b)|\\b(?:minutes?|hours?|noon|midday|midnight|morning|afternoon|evening|tonight|lunch(?:time)?|dinner(?:time)?|o'clock)\\b`,
  "i",
);
const YES = /^\s*(?:yes|yeah|yep|sure|ok(?:ay)?|please|do it)\b[\w\s,!.]{0,20}$/i;

/**
 * Did the user name a time? The model may only set a reminder if so: otherwise it invents one.
 * A short "yes" counts when Amani's last message proposed the time.
 */
export function namesATime(userText: string, lastAgentText = ""): boolean {
  return TIME_CUE.test(userText) || (YES.test(userText) && TIME_CUE.test(lastAgentText));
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
