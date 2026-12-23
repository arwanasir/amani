import { schedule } from "./scheduler";
import type { Block, PeakFocus, Priority, ScheduleInput, ScheduleResult } from "./scheduler";
import { MIN, roundUp } from "./time";
import { validatePlan } from "./validator";
import type { ValidationResult } from "./validator";

/**
 * Re-planning after a check-in. Pure and deterministic: no model, no network.
 *
 * What it does with what it knows (and what it ASSUMES, said openly in the explanation):
 *  - Time that already passed is history. Past task time counts as worked, except for a
 *    "skipped" check-in, where the most recent past task block is not credited.
 *  - When the user says they have started NOTHING (notStarted), no past task time counts, and
 *    the past task and break blocks leave the plan so a later check-in cannot credit them either.
 *  - Tasks the user ticked as done are finished and never rescheduled.
 *  - A task that is not done but has no planned time left gets an assumed OVERRUN_MIN more.
 *  - Fixed blocks (classes, one-off events) stay exactly where they were.
 *  - Nothing is dropped: whatever does not fit is reported, and urgent tasks flag the plan.
 */

export const OVERRUN_MIN = 15;
const STEP_MIN = 5;

export type CheckInStatus = "on_track" | "behind" | "done_early" | "skipped";

export type ReplanTask = {
  id: string;
  title: string;
  estimateMin: number;
  deadline: number | null;
  priority: Priority;
  /** Already finished in an earlier check-in. */
  done: boolean;
};

export type ReplanInput = {
  day: string;
  timezone: string;
  workStart: string;
  workEnd: string;
  peakFocus: PeakFocus;
  now: number;
  status: CheckInStatus;
  /** The user says they have not started any task yet. */
  notStarted?: boolean;
  oldBlocks: Block[];
  tasks: ReplanTask[];
  /** Tasks the user ticked as done in THIS check-in. */
  doneIds: string[];
};

export type ReplanResult = {
  blocks: Block[];
  unscheduled: ScheduleResult["unscheduled"];
  validation: ValidationResult;
  flagged: boolean;
  explanation: string;
  /** Safe to apply without asking when the user chose "auto": nothing flagged, nothing left over. */
  autoSafe: boolean;
  /** Task ids newly finished by this check-in. */
  newlyDone: string[];
};

const hhmm = (ms: number, tz: string) =>
  new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: tz }).format(new Date(ms));

const HEADLINE: Record<CheckInStatus, string> = {
  on_track: "You're on track.",
  behind: "You said you're behind, so I re-planned the rest of the day.",
  done_early: "You finished early, so I pulled the rest of the day forward.",
  skipped: "You skipped your last block, so I re-planned the rest of the day.",
};

export function replan(input: ReplanInput): ReplanResult {
  const step = STEP_MIN * MIN;
  const boundary = roundUp(input.now, step);

  // 1. History: old task/break blocks, clipped at the boundary. Fixed blocks are carried over as-is.
  const history: Block[] = [];
  const fixed: { id: string; title: string; start: number; end: number }[] = [];
  const pastTaskBlocks: Block[] = [];
  for (const b of input.oldBlocks) {
    if (b.kind === "commitment") {
      fixed.push({ id: `fixed-${fixed.length}`, title: b.title, start: b.startsAt, end: b.endsAt });
      continue;
    }
    if (b.startsAt >= boundary) continue; // the future part is replanned
    if (input.notStarted) continue; // it did not happen, so it is not history
    const clipped = { ...b, endsAt: Math.min(b.endsAt, boundary) };
    if (clipped.endsAt <= clipped.startsAt) continue;
    history.push(clipped);
    if (b.kind === "task") pastTaskBlocks.push(clipped);
  }

  // 2. Credit past task time as worked (not the last block when the user skipped it).
  const skippedBlock =
    input.status === "skipped"
      ? [...pastTaskBlocks].sort((a, b) => b.startsAt - a.startsAt)[0]
      : undefined;
  const worked = new Map<string, number>();
  for (const b of pastTaskBlocks) {
    if (b === skippedBlock || !b.taskId) continue;
    worked.set(b.taskId, (worked.get(b.taskId) ?? 0) + (b.endsAt - b.startsAt) / MIN);
  }

  // 3. What is left to do.
  const doneNow = new Set(input.doneIds);
  const newlyDone = input.tasks.filter((t) => !t.done && doneNow.has(t.id)).map((t) => t.id);
  const notes: string[] = [];
  const remaining = input.tasks
    .filter((t) => !t.done && !doneNow.has(t.id))
    .map((t) => {
      const planned = Math.ceil(t.estimateMin / STEP_MIN) * STEP_MIN;
      let left = planned - (worked.get(t.id) ?? 0);
      if (left <= 0) {
        left = OVERRUN_MIN;
        notes.push(`"${t.title}": its planned time is used up but it is not done, so I assumed ${OVERRUN_MIN} more minutes.`);
      }
      return { id: t.id, title: t.title, estimateMin: left, deadline: t.deadline, priority: t.priority };
    });

  // 4. Schedule the remainder from now, around the fixed blocks.
  const sched: ScheduleInput = {
    day: input.day,
    timezone: input.timezone,
    workStart: input.workStart,
    workEnd: input.workEnd,
    peakFocus: input.peakFocus,
    tasks: remaining,
    commitments: [],
    fixed,
    now: input.now,
  };
  const result = schedule(sched);
  const validation = validatePlan(sched, result.blocks, result.unscheduled);
  const flagged = result.flagged || !validation.ok;

  // 5. Explain what changed, task by task.
  const firstStart = (blocks: Block[]) => {
    const m = new Map<string, number>();
    for (const b of [...blocks].sort((x, y) => x.startsAt - y.startsAt)) {
      if (b.kind === "task" && b.taskId && !m.has(b.taskId)) m.set(b.taskId, b.startsAt);
    }
    return m;
  };
  const oldFuture = firstStart(input.oldBlocks.filter((b) => b.startsAt >= boundary));
  const newFuture = firstStart(result.blocks);
  const titleOf = new Map(input.tasks.map((t) => [t.id, t.title]));
  const headline = input.notStarted ? "You haven't started yet, so I re-planned your tasks in full from now." : HEADLINE[input.status];
  const lines: string[] = [headline, `Re-planned from ${hhmm(boundary, input.timezone)}.`];

  for (const id of newlyDone) lines.push(`Done: "${titleOf.get(id)}".`);
  lines.push(...notes);
  const unsched = new Map(result.unscheduled.map((u) => [u.taskId, u]));
  for (const t of remaining) {
    const u = unsched.get(t.id);
    const before = oldFuture.get(t.id);
    const after = newFuture.get(t.id);
    if (u) {
      const why = u.reason === "deadline" ? "it cannot finish before its deadline" : "there is no free time left today";
      lines.push(`"${t.title}": ${u.remainingMin} min no longer fit because ${why}.`);
    } else if (after !== undefined && before === undefined) {
      lines.push(`"${t.title}" now starts at ${hhmm(after, input.timezone)}.`);
    } else if (after !== undefined && before !== after) {
      lines.push(`"${t.title}" moved from ${hhmm(before!, input.timezone)} to ${hhmm(after, input.timezone)}.`);
    }
  }
  if (lines.length === 2) lines.push("Nothing needed to move.");
  if (validation.flagged) {
    lines.push("A task due within 24 hours does not fully fit. Please decide what to move or drop: I will not drop it for you.");
  }
  if (!validation.ok) {
    lines.push("My own safety check found a problem with this plan, so treat it as a rough draft and check it carefully.");
  }

  const blocks = [...history, ...result.blocks].sort((a, b) => a.startsAt - b.startsAt || a.endsAt - b.endsAt);

  return {
    blocks,
    unscheduled: result.unscheduled,
    validation,
    flagged,
    explanation: lines.join("\n"),
    autoSafe: !flagged && validation.ok && result.unscheduled.length === 0,
    newlyDone,
  };
}
