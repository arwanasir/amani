/**
 * What the Today screen shows about the agent. Pure functions: no database, no model.
 * Everything here is derived from stored data, so the screen can never claim something that did not happen.
 */
import { BEHIND_AFTER_MIN, BLOCK_LEAD_MIN, decideNudge } from "./nudges";
import type { NudgeInput } from "./nudges";
import { MIN, localDay, localToUtc } from "./time";

export type HomeBlock = { id?: string; kind: "task" | "break" | "commitment"; taskId: string | null; title: string; startsAt: string; endsAt: string };

export type PlanChange = {
  kind: "moved" | "added" | "removed";
  title: string;
  /** Start time before (moved, removed). */
  from: string | null;
  /** Start time after (moved, added). */
  to: string | null;
};

/** Smaller shifts are only rounding, not worth asking about. */
const MOVED_AFTER_MIN = 5;

/** Each task's next block still to start; else the one running now; else its first. */
function startsByTask(blocks: HomeBlock[], nowMs: number): Map<string, HomeBlock> {
  const out = new Map<string, HomeBlock>();
  const sorted = [...blocks].sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  const wanted = [(b: HomeBlock) => Date.parse(b.startsAt) > nowMs, (b: HomeBlock) => Date.parse(b.endsAt) > nowMs, () => true];
  for (const match of wanted) {
    for (const b of sorted) {
      if (b.kind === "task" && b.taskId && !out.has(b.taskId) && match(b)) out.set(b.taskId, b);
    }
  }
  return out;
}

/** What a proposed re-plan would change compared with the approved plan. Finished tasks are not "removed". */
export function planChanges(approved: HomeBlock[], proposed: HomeBlock[], doneTaskIds: ReadonlySet<string>, nowMs: number): PlanChange[] {
  const before = startsByTask(approved, nowMs);
  const after = startsByTask(proposed, nowMs);
  const out: PlanChange[] = [];
  for (const [id, b] of after) {
    const old = before.get(id);
    if (!old) out.push({ kind: "added", title: b.title, from: null, to: b.startsAt });
    else if (Math.abs(Date.parse(b.startsAt) - Date.parse(old.startsAt)) >= MOVED_AFTER_MIN * MIN) {
      out.push({ kind: "moved", title: b.title, from: old.startsAt, to: b.startsAt });
    }
  }
  for (const [id, b] of before) {
    if (!after.has(id) && !doneTaskIds.has(id)) out.push({ kind: "removed", title: b.title, from: b.startsAt, to: null });
  }
  return out.sort((a, b) => Date.parse(a.to ?? a.from!) - Date.parse(b.to ?? b.from!));
}

export type Watching = { at: string; kind: "reminder" | "block_start" | "behind" | "midday" | "eod"; title: string | null };

/**
 * The next thing Amani will actually do on its own. Nudges are found by asking the real rule
 * (decideNudge) at each moment it could fire, so this cannot promise more than the cron job does.
 */
export function nextWatch(input: NudgeInput, reminder: { text: string; remindAtMs: number } | null): Watching | null {
  const { nowMs, tz } = input;
  const day = localDay(nowMs, tz);
  const candidates = [
    ...input.blocks.flatMap((b) => [b.startsAtMs - BLOCK_LEAD_MIN * MIN, b.endsAtMs + BEHIND_AFTER_MIN * MIN]),
    localToUtc(day, "13:00", tz),
    localToUtc(day, input.workEnd, tz) - 30 * MIN,
  ]
    .filter((t) => t > nowMs)
    .sort((a, b) => a - b);

  for (const t of candidates) {
    if (reminder && reminder.remindAtMs <= t) break;
    const n = decideNudge({ ...input, nowMs: t });
    if (!n) continue;
    const block = input.blocks.find((b) => n.key.endsWith(`:${b.id}`));
    return { at: new Date(t).toISOString(), kind: n.kind, title: block?.title ?? null };
  }
  return reminder ? { at: new Date(Math.max(reminder.remindAtMs, nowMs)).toISOString(), kind: "reminder", title: reminder.text } : null;
}

/**
 * The greeting when a plan already exists: what is on now or next, instead of "how are you?".
 * Null when nothing is left, so the normal greeting is used.
 */
export function briefing(
  blocks: HomeBlock[],
  status: "approved" | "proposed",
  who: { name: string | null; part: string },
  nowMs: number,
  hhmm: (ms: number) => string,
): string | null {
  const left = blocks.filter((b) => b.kind === "task" && Date.parse(b.endsAt) > nowMs).sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  const first = left[0];
  if (!first) return null;
  const hello = `Good ${who.part}${who.name ? `, ${who.name}` : ""}.`;
  if (status === "proposed") return `${hello} Your plan is waiting for your OK.`;
  const tasks = new Set(left.map((b) => b.taskId ?? b.title)).size;
  const now = Date.parse(first.startsAt) <= nowMs;
  const next = now ? `Right now it is "${first.title}", until ${hhmm(Date.parse(first.endsAt))}.` : `Next is "${first.title}" at ${hhmm(Date.parse(first.startsAt))}.`;
  return `${hello} ${tasks === 1 ? "One task is" : `${tasks} tasks are`} left today. ${next}`;
}

export type ActionRow = { kind: string; status: string; input: unknown; output: unknown };

const obj = (v: unknown) => (v ?? {}) as Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" && v !== "" ? v : null);

const NUDGE_LABELS: Record<string, string> = {
  block: "Reminded you a block was starting",
  behind: "Checked on a block with no focus logged",
  midday: "Did the midday check",
  eod: "Sent the end-of-day wrap-up",
};

const SETTING_LABELS: Record<string, string> = {
  daily_focus_goal_min: "focus goal",
  max_nudges_per_day: "nudges",
  water_every_min: "water reminders",
  work_start: "working hours",
  work_end: "working hours",
  peak_focus: "peak time",
  tone: "tone",
  autonomy: "autonomy",
  blocked_sites: "blocked sites",
  display_name: "your name",
  role_type: "your role",
  timezone: "time zone",
};

/** A log row in plain words, or null when the row did not change or deliver anything. */
export function actionLabel(r: ActionRow): string | null {
  if (r.status === "failed") return null;
  const input = obj(r.input);
  const output = obj(r.output);
  switch (r.kind) {
    case "schedule":
    case "intake": {
      if (!str(output.planId)) return null;
      const n = Number(output.tasks);
      const what = n > 0 ? `${n} ${n === 1 ? "task" : "tasks"}` : "your day";
      return output.autoApplied ? `Planned ${what} and applied the plan` : `Planned ${what} for your OK`;
    }
    case "replan":
      if (!str(output.planId)) return null;
      return output.autoApplied ? "Re-planned the rest of your day and applied it" : "Re-planned the rest of your day";
    case "reminder": {
      const text = str(output.text)?.replace(/^Reminder: /, "");
      const verb = input.event === "delivered" ? "Sent your reminder" : "Set a reminder";
      return text ? `${verb}: ${text}` : verb;
    }
    case "nudge":
      return input.key === "water" ? "Reminded you to drink water" : (NUDGE_LABELS[String(input.key)] ?? "Sent you a check-in");
    case "settings": {
      if (input.area === "memory") {
        if (str(output.saved)) return `Remembered: ${output.saved}`;
        return str(output.forgot) ? `Forgot: ${output.forgot}` : null;
      }
      if (input.area === "commitments") {
        if (str(output.added)) return `Added a fixed commitment: ${output.added}`;
        return str(output.removed) ? `Removed a fixed commitment: ${output.removed}` : null;
      }
      const names = [...new Set(Object.keys(output).map((k) => SETTING_LABELS[k]).filter(Boolean))];
      return names.length ? `Updated ${names.join(", ")}` : null;
    }
    case "summary":
      return "Summed up a past day for my memory";
    case "command": {
      const reply = str(output.reply) ?? "";
      if (input.command === "plan_card_approve" && reply.startsWith("Approved")) return "You approved the plan";
      if (input.command === "plan_card_reject" && reply.startsWith("Okay, I dropped")) return "You turned down a proposal";
      return null;
    }
    default:
      return null;
  }
}
