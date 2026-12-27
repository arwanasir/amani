import { computeFacts, hasActivity } from "./praise";
import { HOUR, MIN, localDay, localToUtc } from "./time";

/**
 * Proactive nudges. Pure rules: given the facts of one user at one instant, which nudge (if any)
 * is due now. No model, no database. Every nudge text is built here from real data, so a nudge
 * can never state something that did not happen.
 *
 * Rules: nothing outside working hours (quiet hours), at most `maxPerDay` per local day, at most
 * one per run, and every nudge has a key so it is sent once only. Reminders you asked for are
 * handled separately and are not limited by quiet hours or the daily maximum.
 */

export type NudgeInput = {
  nowMs: number;
  tz: string;
  workStart: string; // "HH:MM"
  workEnd: string;
  maxPerDay: number;
  goalMin: number;
  sentToday: number; // nudges already sent this local day
  sentKeys: ReadonlySet<string>;
  hasApprovedPlan: boolean;
  blocks: { id: string; taskId: string | null; title: string; startsAtMs: number; endsAtMs: number }[]; // task blocks of the approved plan
  tasks: { id: string; status: string }[];
  sessions: { startedAtMs: number; endedAtMs: number | null; actualMin: number | null; blockedAttempts: number }[];
  checkInAtMs: number[]; // check-ins made today
};

export type Nudge = { key: string; kind: "block_start" | "behind" | "midday" | "eod"; text: string };

export const BLOCK_LEAD_MIN = 10;
export const BEHIND_AFTER_MIN = 15;
export const BEHIND_WINDOW_MIN = 120;
export const BEHIND_NOTE = "Tap \"I'm behind\" and I'll re-plan the rest of your day, or \"All good\" if it's fine.";

/** Buttons and cards that go with each kind of nudge, so a reply is one tap away. */
export function nudgeExtras(kind: Nudge["kind"]): { chips: string[]; card: { type: "open"; view: "focus" } | null } {
  if (kind === "behind") return { chips: ["I'm behind", "All good"], card: null };
  if (kind === "block_start") return { chips: [], card: { type: "open", view: "focus" } };
  if (kind === "eod") return { chips: ["How did I do?", "Plan tomorrow"], card: null };
  return { chips: [], card: null };
}

const hhmm = (ms: number, tz: string) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ms));

export function inWorkingHours(nowMs: number, tz: string, workStart: string, workEnd: string): boolean {
  const day = localDay(nowMs, tz);
  return nowMs >= localToUtc(day, workStart, tz) && nowMs < localToUtc(day, workEnd, tz);
}

export function decideNudge(i: NudgeInput): Nudge | null {
  if (i.maxPerDay <= 0 || i.sentToday >= i.maxPerDay) return null;
  if (!inWorkingHours(i.nowMs, i.tz, i.workStart, i.workEnd)) return null;
  const day = localDay(i.nowMs, i.tz);
  const unsent = (k: string) => !i.sentKeys.has(k);

  if (i.hasApprovedPlan) {
    // 1. A focus block is about to start.
    for (const b of i.blocks) {
      const key = `block:${b.id}`;
      if (unsent(key) && b.startsAtMs - i.nowMs <= BLOCK_LEAD_MIN * MIN && b.startsAtMs - i.nowMs > -2 * MIN) {
        return { key, kind: "block_start", text: `"${b.title}" starts at ${hhmm(b.startsAtMs, i.tz)}. Ready? Tap the button to open the Focus Room.` };
      }
    }
    // 2. A block ended a while ago, the task is not done and there is no sign of work or a check-in.
    for (const b of i.blocks) {
      const key = `behind:${b.id}`;
      const late = i.nowMs - b.endsAtMs;
      if (!unsent(key) || late < BEHIND_AFTER_MIN * MIN || late > BEHIND_WINDOW_MIN * MIN) continue;
      const task = i.tasks.find((t) => t.id === b.taskId);
      if (!task || task.status === "done") continue;
      const worked = i.sessions.some(
        (s) => s.startedAtMs < b.endsAtMs + BEHIND_AFTER_MIN * MIN && (s.endedAtMs ?? i.nowMs) > b.startsAtMs - BLOCK_LEAD_MIN * MIN,
      );
      const checked = i.checkInAtMs.some((t) => t >= b.startsAtMs);
      if (worked || checked) continue;
      return { key, kind: "behind", text: `You planned "${b.title}" until ${hhmm(b.endsAtMs, i.tz)}, but I see no focus session or check-in for it. ${BEHIND_NOTE}` };
    }
  }

  const facts = computeFacts({
    sessions: i.sessions.map((s) => ({ actualMin: s.actualMin, blockedAttempts: s.blockedAttempts })),
    goalMin: i.goalMin,
    tasks: i.tasks,
  });

  // 3. Midday check (13:00 to 15:00).
  const midKey = `midday:${day}`;
  if (unsent(midKey) && i.nowMs >= localToUtc(day, "13:00", i.tz) && i.nowMs < localToUtc(day, "15:00", i.tz)) {
    return { key: midKey, kind: "midday", text: `Midday check: ${facts.focusedMin} of your ${facts.goalMin} focus minutes so far (${facts.percentOfGoal}%).` };
  }

  // 4. Wrap-up in the last 30 minutes of the working day.
  const eodKey = `eod:${day}`;
  if (unsent(eodKey) && i.nowMs >= localToUtc(day, i.workEnd, i.tz) - 30 * MIN) {
    const text = hasActivity(facts)
      ? `Wrap-up: you focused ${facts.focusedMin} min today (${facts.percentOfGoal}% of your ${facts.goalMin} min goal) and finished ${facts.tasksDone} of ${facts.tasksTotal} tasks. Tap "How did I do?" for a personal summary.`
      : "Wrap-up: no focus time is logged today. Tell me what's on tomorrow and I'll plan it.";
    return { key: eodKey, kind: "eod", text };
  }
  return null;
}

/** Choices offered in Settings, in minutes. 0 = off. */
export const WATER_CHOICES = [0, 60, 90, 120] as const;

/** Messages the user asked for (reminders, water) do not count against the daily maximum of check-ins. */
export const countsAsCheckIn = (key: string) => !key.startsWith("reminder:") && !key.startsWith("water:");

/**
 * A water reminder, if one is due: one per interval of the working day, the first after one full interval.
 * The key names the interval, so each is sent once and missed ones are not piled up.
 */
export function waterNudge(i: {
  nowMs: number;
  tz: string;
  workStart: string;
  workEnd: string;
  everyMin: number;
  sentKeys: ReadonlySet<string>;
}): { key: string; text: string } | null {
  if (i.everyMin <= 0 || !inWorkingHours(i.nowMs, i.tz, i.workStart, i.workEnd)) return null;
  const day = localDay(i.nowMs, i.tz);
  const slot = Math.floor((i.nowMs - localToUtc(day, i.workStart, i.tz)) / (i.everyMin * MIN));
  const key = `water:${day}:${slot}`;
  if (slot < 1 || i.sentKeys.has(key)) return null;
  return { key, text: "Time for some water." };
}

export const startOfLocalDayMs = (nowMs: number, tz: string) => localToUtc(localDay(nowMs, tz), "00:00", tz);
export { HOUR };
