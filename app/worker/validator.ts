import {
  commitmentIntervals,
  dayWindow,
  isDueSoon,
  normalizedEstimate,
  resolveOptions,
} from "./scheduler";
import type { Block, ScheduleInput, Unscheduled } from "./scheduler";
import { MIN } from "./time";

/**
 * Independent re-check of a plan. It does not trust the scheduler: it only
 * looks at the blocks. Used on every plan before the user sees it, and again
 * on any plan produced by a re-plan.
 */

export type ViolationCode =
  | "bad_block"
  | "outside_hours"
  | "in_past"
  | "overlap"
  | "commitment_conflict"
  | "deadline_missed"
  | "block_too_long"
  | "missing_break"
  | "short_break"
  | "unknown_task"
  | "task_not_accounted";

export type Violation = { code: ViolationCode; message: string; taskId?: string };

export type ValidationResult = {
  /** No rule is broken. A plan can be ok and still flagged. */
  ok: boolean;
  violations: Violation[];
  /** A task due within 24 h is not fully scheduled: the user must decide. */
  flagged: boolean;
  urgentUnscheduled: string[];
};

export function validatePlan(
  input: ScheduleInput,
  blocks: Block[],
  unscheduled: Unscheduled[],
): ValidationResult {
  const o = resolveOptions(input);
  const v: Violation[] = [];
  const add = (code: ViolationCode, message: string, taskId?: string) =>
    v.push({ code, message, taskId });

  const win = dayWindow(input);
  const commits = commitmentIntervals(input);
  const tasks = new Map(input.tasks.map((t) => [t.id, t]));
  const work = blocks.filter((b) => b.kind !== "commitment");

  for (const b of blocks) {
    if (!Number.isFinite(b.startsAt) || !Number.isFinite(b.endsAt) || b.endsAt <= b.startsAt) {
      add("bad_block", `Block "${b.title}" has an invalid time range`, b.taskId ?? undefined);
    }
  }

  for (const b of work) {
    if (b.startsAt < win.start || b.endsAt > win.end) {
      add("outside_hours", `"${b.title}" is outside working hours`, b.taskId ?? undefined);
    }
    if (b.startsAt < input.now) {
      add("in_past", `"${b.title}" starts before now`, b.taskId ?? undefined);
    }
    for (const c of commits) {
      if (b.startsAt < c.end && b.endsAt > c.start) {
        add("commitment_conflict", `"${b.title}" overlaps "${c.title}"`, b.taskId ?? undefined);
      }
    }
  }

  const sorted = [...work].sort((a, b) => a.startsAt - b.startsAt);
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      if (sorted[j].startsAt >= sorted[i].endsAt) break;
      add("overlap", `"${sorted[i].title}" overlaps "${sorted[j].title}"`);
    }
  }

  const taskBlocks = sorted.filter((b) => b.kind === "task");
  for (const b of taskBlocks) {
    const t = b.taskId ? tasks.get(b.taskId) : undefined;
    if (!t) {
      add("unknown_task", `Block "${b.title}" refers to a task that does not exist`, b.taskId ?? undefined);
      continue;
    }
    if (t.deadline !== null && b.endsAt > t.deadline) {
      add("deadline_missed", `"${t.title}" runs past its deadline`, t.id);
    }
    if (b.endsAt - b.startsAt > o.maxBlockMin * MIN) {
      add("block_too_long", `"${t.title}" has a block longer than ${o.maxBlockMin} min`, t.id);
    }
  }
  for (let i = 1; i < taskBlocks.length; i++) {
    if (taskBlocks[i - 1].endsAt === taskBlocks[i].startsAt) {
      add("missing_break", `No break between "${taskBlocks[i - 1].title}" and "${taskBlocks[i].title}"`);
    }
  }
  for (const b of work.filter((x) => x.kind === "break")) {
    if (b.endsAt - b.startsAt < o.breakMin * MIN) {
      add("short_break", `A break is shorter than ${o.breakMin} min`);
    }
  }

  // Every task must be accounted for: scheduled + unscheduled = estimate.
  const scheduledMs = new Map<string, number>();
  for (const b of taskBlocks) {
    if (b.taskId) scheduledMs.set(b.taskId, (scheduledMs.get(b.taskId) ?? 0) + (b.endsAt - b.startsAt));
  }
  const leftMs = new Map<string, number>();
  for (const u of unscheduled) {
    if (!tasks.has(u.taskId)) {
      add("unknown_task", `Unscheduled entry refers to an unknown task`, u.taskId);
      continue;
    }
    leftMs.set(u.taskId, (leftMs.get(u.taskId) ?? 0) + u.remainingMin * MIN);
  }
  for (const t of input.tasks) {
    const want = normalizedEstimate(t.estimateMin, o.stepMin) * MIN;
    const have = (scheduledMs.get(t.id) ?? 0) + (leftMs.get(t.id) ?? 0);
    if (have !== want) {
      add("task_not_accounted", `"${t.title}" is not fully accounted for`, t.id);
    }
  }

  const urgentUnscheduled = [
    ...new Set(
      unscheduled
        .filter((u) => {
          const t = tasks.get(u.taskId);
          return t && isDueSoon(t, input.now, o.urgentHours);
        })
        .map((u) => u.taskId),
    ),
  ];

  return {
    ok: v.length === 0,
    violations: v,
    flagged: urgentUnscheduled.length > 0,
    urgentUnscheduled,
  };
}
